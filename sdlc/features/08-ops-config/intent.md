# Intent: Queue monitor, daily counts and center configuration
Author: Sid Krishnaraj (drafted by planner) · Status: draft · Date: 2026-12-12
Roadmap item: 08-ops-config · Release: R1 · PRD: OPS-01 "Admin can view active queue and basic daily counts" (Should), OPS-02 "center configuration for flavors, counters, and plan templates" (Should) [Certain: PRD §7]. Moves product metric: "Pilot visits recorded digitally ≥ 80 %" (roadmap "Adoption", which product.md does not define; O-1) and gives the data for "Peak wait vs baseline" [Certain: product.md metrics table].

## Owner decisions (before the intent; 12 Dec 2026, 11:20 IST)
1. **Split.** **08-A** (no migration, no architecture.md change, runs now beside 07): console queue monitor + basic daily counts (OPS-01); platform-admin edit form for the poll settings over the existing audited `console-admin` action `platform.settings` (D-59 gave this UI to 08); centers list shows active centers by default. **08-B** (after 07 frees the locks): audited admin menu/flavour configuration, replacing the unaudited service-role tool `ops_upsert_menu_item` (D-46: "history stable when 08 edits menus").
2. Counter configuration and plan templates move to Later (not R1).
3. Queue monitor and daily counts: center admins (own centers) and platform admins, web console only; no Android screen.
4. Guest-visit counts depend on 07-B's visit-kind flag (07 O-5); 08 adds no schema for it.
5. Merge order 07 → 08; 07 adds its Audit nav entry first (07 O-9), 08 rebases.

## Problem
- **Admins are blind to the floor.** At peak the admin cannot see how long the tea or shake queue is, or which token has waited longest, without walking to the counter or borrowing a staff phone. The console nav shows "Queue" and "Settings" as disabled "soon" items [Certain: `apps/web/components/console/nav.ts` l.31–33]. The data exists: every order carries `queued_at`, `preparing_at`, `served_at`, `completed_at`, `cancelled_at` set by trigger (D-58) [Certain: M 20261210000001 l.33–41, l.87, l.127–130].
- **Nobody can say whether the pilot works.** "Visits recorded digitally ≥ 80 %" and "peak wait −25 %" have no report. Today the numbers exist only as rows. The only nightly checks are reconciliation and timing, not counts per day.
- **Settings can only be changed by hand.** The action works: platform admin only, bounds checked, idempotent, one audit row [Certain: `console-admin/index.ts` l.214–225; M 20261210000002 l.22–97]. It has no UI, so until now a change meant "Claude on dev, owner on staging/prod" through raw calls (05 R-10 (a)). Phones and TVs re-read settings every 10 min [Certain: `packages/domain/src/queue.ts` l.54].
- **The centers list is unusable on dev.** `loadCenters()` pages through every center (1000 per request) and sorts in JS [Certain: `apps/web/lib/centers-query.ts` l.16–30]. Dev holds ~3,440 inactive `e2e-tmp-*` centers, so the hosted axe test needed a 90 s timeout, marked "Temporary: the 08 proposal … is meant to replace it" [Certain: `e2e/console-a11y.spec.ts` l.38–44].
- **Menu edits leave no trace (08-B).** `ops_upsert_menu_item` writes no audit row and is service-role tooling only [Certain: M 20261206000002 l.18–21]. A center cannot change a flavour without the owner running a script.

## Proposed outcome
**08-A (console only, ≈ 5–6 days):**
- **Queue monitor** `/console/queue` for the active center: open tea and shake orders per counter (token, state, time waiting, longest wait first), plus counts. Read-only, no queue actions (D-56: actions are staff's). Refreshes per O-3.
- **Daily counts** for a center and a center-local service day (today plus the previous 6, per O-2): check-ins (visits), served, staff-cancelled, day-closed (no-shows), still active, refunds, and tea wait / shake wait median and p90 by hour. Guest visits appear only after 07-B (decision 4).
- **Settings** (platform admin only): a form with the three values (staff poll interval, TV poll interval, TV served linger; O-4), current values shown, saved through `platform.settings`, with a note that devices pick up a change within 10 min.
- **Centers list:** active only by default, with a "Show inactive" toggle (O-5).

**08-B (after 07 frees the locks, ≈ 3–4 days, sized in the spec):** center admins add, rename, reorder and deactivate tea flavours, temperatures and shakes for their center through an audited `console-admin` action and definer function; never delete; order labels keep their snapshot (D-46).

## Verified feasibility of 08-A (no migration)
- **Center admins can read the data under RLS.** `visits_select` and `orders_select` allow staff/center_admin of the center and all platform admins [Certain: M 20261210000001 l.291–303]. `credit_ledger` refunds are center-admin readable (ledger family, D-36).
- **`staff_queue` does not serve platform admins.** The view and `queue_visit_extras` filter on `my_center_ids('{staff,center_admin}')` only [Certain: M 20261211000001 l.22, l.46], and `user_center_ids` returns role rows, not all centers [Certain: M 20261201000001 l.127–136]. A platform admin without a center role gets 0 rows and no names. So the monitor reads the base tables `visits` + `orders` (embedded select) for both roles, or shows names only to center admins (O-6).
- **Counts without a view.** A day's rows come from `visits?center_id=eq.…&service_day=eq.…` with embedded `orders(…)`, which matches the unique index `(center_id, service_day, token_no)` [Certain: M 20261206000001 l.45]. It is aggregated in `apps/web/lib` (JS). PostgREST aggregates are off by default and are not relied on [Likely]. Pilot volume is ≈ 100s of visits/day. Above 1000 visits/day the read pages like `loadCenters` (max_rows 1000). **A SQL view or RPC for counts would be a migration. It is not planned for 08-A.**
- **Timing.** No nightly gate covers this read. The volume seed has no visits [Certain: no `visits` in `scripts/seed-volume.*`]. A new gate (T17) would change `regression.yml` and architecture.md's gate list, so it cannot be in 08-A (O-7).
- **Browser polling goes through Vercel.** Console cookies are httpOnly [Certain: architecture.md Auth; `lib/active-center.test.ts` l.56], so the browser cannot read Supabase itself. Each refresh is one Vercel function call (O-3).
- **The `ConsoleAction` union lacks `platform.settings`** [Certain: `apps/web/lib/supabase-server.ts` l.123–137]. Adding it is a web-only change.

## Success metrics
1. **Adoption (proposed definition, O-1):** digital visits per center per day ÷ paper count of visitors on the same days ≥ 80 % after training. Numerator from daily counts; denominator a paper tally at the pilot [Uncertain: needs the owner to arrange the tally, like the peak-wait baseline].
2. **Peak wait data:** for every service day, tea wait (`queued_at → served_at`) and shake wait (`queued_at → served_at`) median and p90 per hour are shown. They match a SQL check on the same fixture day exactly (CI) [Certain the timestamps exist; the baseline definition must match the paper method, O-8].
3. **Monitor freshness:** a staff action is visible on the monitor within its refresh interval + 1 s (Playwright, ephemeral stack).
4. **Isolation:** a center admin sees 0 rows or counts of another center (Playwright + existing RLS pgTAP). A platform admin sees any active center.
5. **Settings:** a valid save writes exactly one audit row, and an identical save writes none (noop). Out-of-bounds input is refused in the form before any call. Proven by e2e against the existing function.
6. **Centers list:** the hosted `/console/centers` default render lists only active centers. Removing the 90 s relaxation is proposed after 08 (O-5).

## Constraints
- **08-A: no migration, no architecture.md edit** (decision 1). 07 holds both locks. 08-B schema steps run only in the slot that 07 approved: after the 07-A merge and before 07-B's first migration (07 O-8 (b)) [Certain: 07 intent gate].
- **Android build reuse:** no change under `packages/**` or to the lockfile, so the E2E APK stays warm [Certain: architecture.md Release policy]. Error copy lives in `@wp/domain` (`errorCopy.ts` l.60, l.275). So the settings form validates bounds itself and shows web-local copy. It does not edit domain copy (05 P-4 left `invalid_value` console copy "for 08"). Changing domain copy instead costs one cold Android build (~40 min, once).
- **D-30:** every console read and write names its center explicitly, never through the cookie fallback. **D-27:** no phones on the monitor. **D-56:** no queue action from the console. Principle 5: show the least personal data needed.
- **Existing tests that 08-A contradicts (owner ruling needed, O-9):** `lib/console-nav.test.ts` l.11–34 pin Queue and Settings as "soon". `lib/centers-query.test.ts` (a) pins the exact query with no `is_active` filter. `e2e/centers.spec.ts` l.268 expects "○ Inactive" on the list right after a deactivation.
- **Tests:** full suite per PR. DB, functions and e2e run in CI only (D-08). Fixtures only. Settings e2e restore 2000/2000/60 (as `console-admin.test.ts` does). A settings test must never run on a shared hosted environment while other suites poll (O-4).
- **Merge/rebase:** 07 also edits `nav.ts` (Audit, perhaps Credits) and the console shell. 08 rebases after 07-A (decision 5).

## Behaviour that must not change
`staff_queue`/`staff_unserved_visits` columns and filters (05 P-3) · `tv_board`, `tv_settings` (D-60) · `admin_set_platform_settings` bounds, gate and audit shape (D-59) · polling contract D-57 · center detail pages for inactive centers (still reachable by slug; `console-a11y.spec.ts` l.173) · the platform admin's center picker (already active-only, `lib/access.ts` l.66–72) · D-27, D-30, D-41, D-46 snapshots · every 01–07 test green · `mobile-native-unchanged` green; no mobile change at all.

## Out of scope
Counter configuration and plan templates (Later; decision 2) · Android monitor (decision 3) · staff-facing counts · CSV export, charts beyond simple tables, date ranges beyond O-2 · per-center poll overrides (D-59 "later") · guest counts before 07-B · any migration in 08-A · new nightly gates in 08-A (O-7) · Realtime · a paper-baseline tool.

## Open questions
- **O-1 "Adoption" metric.** Not in product.md. **Recommend:** use the existing "visits recorded digitally ≥ 80 %" with the definition in metric 1, and propose that the orchestrator puts it in the roadmap row.
- **O-2 Day range.** (a) Today only; (b) today + previous 6 service days; (c) any date. **Recommend (b)**: covers a pilot week and matches the 7-day Not served window. (c) needs paging and a timing check.
- **O-3 Monitor refresh.** (a) Manual "Refresh" only; (b) auto every 30 s while the tab is visible, plus manual; (c) the staff interval (2 s). **Recommend (b)**: about 1,200 Vercel calls per open tab per 10 h day, against 18,000 for (c). It is a monitor, not the counter (principle 1). It is stale-marked after 2 × interval, as D-57.
- **O-4 Settings scope.** The action needs all three values, so the form shows all three, including the TV linger (0–600 s). **Recommend:** platform admin only, all three fields, a confirm step that shows old → new. CI writes settings only on the ephemeral stack, never on hosted dev, because the nightly TV/staff tests depend on 2000/2000/60.
- **O-5 Centers list.** Default active-only with a "Show inactive" toggle (`?show=inactive`, still keyset-paged). **Recommend yes.** Keep the hosted 90 s axe relaxation until 08 merges, then propose its removal (it is recorded in D-62, an architecture.md change once the lock is free).
- **O-6 Names on the monitor.** (a) Tokens only, for both roles (base tables; same as the TV); (b) member names for center admins via `staff_queue`, tokens for platform admins. **Recommend (a)**: one read path, least data (principle 5), and a monitor needs no names. The staff app already has them.
- **O-7 Timing gate.** **Recommend** no gate in 08-A. Instead, a one-off measurement step on dev: EXPLAIN ANALYZE of the day read over a 300-visit day built and rolled back, recorded in plan.md. Then propose a T17 nightly gate for after the locks are released. [Uncertain: performance at pilot volume is inferred, not measured.]
- **O-8 Wait definition for the peak-wait metric.** Tea wait = check-in accepted (`tea.queued_at`) → tea `served_at`. Shake wait = unlock → `served_at`. "Peak" = the busiest hour by check-ins. **Recommend** the owner confirms that the paper baseline measures the same span (arrival at the counter → tea handed over). Otherwise the −25 % comparison is not like for like.
- **O-9 Test contract changes.** Approve that the tester may change the "soon" assertions for Queue and Settings in `console-nav.test.ts`, the query-shape case (a) in `centers-query.test.ts`, and `centers.spec.ts` l.268 (list badge after a deactivation: toggle on, or a detail-page check). The ruling covers only these.
- **O-10 08-B menu config scope.** **Recommend:** center admin (own center) + platform admin. Actions: add, rename, reorder, deactivate/reactivate items; one audit row each; no delete; labels 1–40 chars (existing CHECK). Staff phones see changes on their next menu read. Confirm whether "flavors" also covers shakes and temperatures (recommend yes, all three `menu_item_kind`s).

## Sizing and scope flags
08-A ≈ 5–6 working days (monitor 2, counts 1.5, settings 1, centers 0.5, plus spec/tests), inside ~1 week [Likely; from 05/06 durations]. Each of these would push it past a week or into schema: a SQL view or RPC for counts (migration → 08-B slot); any `packages/domain` change (cold build, small); O-2 (c) or O-3 (c). 08-B depends on the lock slot. If 07-B's first migration starts before 08-B's spec is approved, 08-B waits until 07 merges.
