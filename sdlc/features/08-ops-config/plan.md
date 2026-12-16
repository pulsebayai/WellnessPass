# Plan: 08 ops-config
Spec: ./spec.md · Status: not started (intent draft only)

## Session log
### 2026-12-12
- Done: owner scope decisions (11:20 IST): 08-A no-migration (queue monitor + daily counts, poll-interval settings UI, centers list active-by-default), 08-B audited menu config after 07's locks; counters and plan templates → Later; monitor for center + platform admins only. Roadmap PR #114 merged. Planner drafted intent.md (e60e9a2, Status: draft, O-1..O-10 open).
- In progress: none.
- Blocked / failing: **parked by the owner (12 Dec 11:22): 08 waits until 07 ships** (review capacity and usage limits).
- Next step: after 07 merges, rebase on main, re-check the planner's code facts (07 changes visits/audit/nav), then the intent gate (O-1..O-10, incl. O-9 ruling on 3 existing tests). 08-B no longer needs a lock slot once 07 has released both locks.
- Decisions made (flag for architecture.md): none.

#### planner · intent · 2026-12-12
- Read: CLAUDE.md, product/architecture/roadmap, PRD §7, 07 intent, console + migrations cited in intent.md
- Produced: intent.md (e60e9a2)
- State: done (draft; awaiting owner gate)
- Assumptions / open issues: [Uncertain] count performance at pilot volume (O-7 measurement); [Uncertain] paper tally and wait baseline match O-1/O-8
- Next: owner — intent gate after 07 ships

### 2026-12-16
#### planner · intent refresh · 2026-12-16
- Read: CLAUDE.md, product/architecture (D-62..D-65)/roadmap, 07 spec.md + spec-07b.md + plan-07b.md (B14–B16), merged code at cd626da (nav.ts, console-nav.test.ts, supabase-server.ts, actions.ts, centers-query.ts(+test), console-a11y/centers/audit-log specs, access.ts, console-admin `platform.settings`, migrations 20261204000001…20261215000002, seed-volume)
- Produced: intent.md refreshed (Status: draft): "What 07 changed" section; daily counts split by `visits.kind`, credit-backs over member visits only, guest drinks served without a credit, tokens used + guests/hour as a signal (no alert); nav after "Audit log"; lock timing (08-A build after 07 B15, 08-B migration after B16; R-7 loan note); settings e2e vs `audit-log.spec.ts` UX-AC-21 shared row; decisions P-1..P-8; open questions renumbered O-1..O-5
- State: done (draft; awaiting owner intent gate)
- Assumptions / open issues: [Certain] citations re-read at cd626da; [Likely] PostgREST aggregates off; 08-A 6–7 days; [Uncertain] count read performance (P-4 measurement), paper tally / wait span match (O-1)
- Next: owner — intent gate (O-1..O-5, P-1..P-8 overridable); then architect/designer spec for 08-A

#### architect · spec 08-A technical sections · 2026-12-16
- Read: CLAUDE.md, product/architecture (D-27/D-30/D-56/D-57/D-59/D-62/D-63/D-64/D-65)/roadmap, intent.md (approved), this log, 07 spec.md + spec-07b.md (style, fix #4), ux-08a.md (designer draft, uncommitted), web console code (nav.ts, centers-query.ts(+test), CentersTable, access.ts, active-center.ts, supabase-server.ts, actions.ts, audit page/query, audit-copy.ts, AdjustCreditsDialog, proxy.ts, playwright.config.ts), console-admin `platform.settings`, migrations 0420/0610/0612/1001/1002/1202/1203/1501/1502
- Produced: spec-08a.md (Status: draft): ACs AC-A1..A21, FRs, NFRs, Data model "None", API (monitor read + GET `/console/queue/live` with 200/400/401/403 `center_unavailable`/409 `center_changed`/503, daily counts read + aggregation rules, nearest-rank percentile with exact SQL check, settings action with expected-values guard, centers `loadCenters({activeOnly})`, nav), existing code + O-4 test rows by file:line, answers to the UX draft, owner decisions A-1..A-6, proposed architecture changes (8, none applied: 07 holds the lock), risks
- State: done (draft; awaiting designer merge by orchestrator, then owner spec gate)
- Assumptions / open issues: [Certain] no migration needed; [Likely] PostgREST needs the hint `orders!orders_visit_center_fk` (unhinted = PGRST201; `orders_visit_fk` would drop guest orders); [Likely] embedded orders not cut by max_rows; [Uncertain] read performance until the P-4 dev measurement; O-4 case (a) change unnecessary under A-2 (a)
- Next: orchestrator merges ux-08a.md; owner decides A-1..A-6 (+ UX-1..UX-5); then tester test strategy

#### designer · spec UX 08-A · 2026-12-16 (committed by the orchestrator)
- Read: CLAUDE.md, product.md, architecture.md, 08 intent.md (approved 16 Dec), ui-reference.md, 07 spec.md UX §0–§11, spec-07b.md §B5/§B6/§B8, console code (ConsoleShell, nav.ts, audit page, AuditLogTable, CentersTable, centers-query, StatusBadge, OfflineBanner, loading, stale-notice, audit-copy), `staffOrderStateLabel`, `admin_set_platform_settings`.
- Produced: `sdlc/features/08-ops-config/ux-08a.md` (UX flows, states, copy, UX-AC-A1..A30); linked from spec-08a.md "UX flows & screens".
- State: done (draft).
- Assumptions: [Likely] counts as a sub-page under Queue (UX-1); [Likely] guest tag contrast from tokens; percentile method + hour buckets answered by the architect (nearest rank; visits by `accepted_at` hour, waits by `queued_at` hour).
- Next: tester — Test strategy for spec-08a; planner — AC check vs intent; then owner spec gate (A-1..A-6, UX-1..UX-5).

#### orchestrator · owner standing instruction · 2026-12-16 11:47 IST
- Owner (in meetings for a few hours): "Please proceed with your recommendation as default." Applied to every 08 gate decision until the owner returns; each decision taken this way is logged as **"owner default (16 Dec 11:47)"** with the recommended option, and the owner may reverse any of them. Not covered: merges to main and anything irreversible (explicit per-PR OK still required, CLAUDE.md).

#### tester · spec 08-A Test strategy · 2026-12-16
- Read: CLAUDE.md (D-44, test paths, hygiene), architecture.md (Test paths, test data, D-62 hosted relaxations, nightly policy, prod smoke), intent.md (approved; metrics 2–7, O-4), spec-08a.md (AC-A1..A21, API §1–§5, risks), ux-08a.md (UX-AC-A1..A30), 07 spec.md / spec-07b.md Test strategy (style), apps/web tests: console-nav.test.ts, centers-query.test.ts, console-dialogs-redirect/adjust-dialog-keys/console-actions-adjust/access-changed-route/audit-filters-props/tv-board-logic/error-copy/audit-copy tests, e2e centers/console-shell/console-a11y/audit-log (l.610, l.736)/tv-board/tv-visibility/smoke specs, test-utils (admin-db createGuestVisit/endGuestVisit, checkin, queue-action, tv), playwright.config.ts, proxy.ts, CentersTable.tsx, centers-query.ts, nav.ts, ci.yml web e2e job, regression.yml, android-e2e-fingerprint.sh
- Produced: spec-08a.md "Test strategy" (§1 files, §3/§3a AC and UX-AC maps, §4 SQL checks, §5 fixtures/hygiene, §6 isolation (no new pgTAP), §7 smoke pins, §8 Android none, §9 existing-test changes + L-1 sweep, §10 red reasons, §11 flags T-A1..T-A10, §12 batches, §13 testability IDs). No test files.
- State: done (draft; for the owner spec gate)
- Assumptions: [Certain] only O-4 #1 (console-nav l.11/14/24/33) and #3 (centers.spec l.267) change under A-2 (a) and A-6 (b); [Certain] `console-shell.spec.ts:410` "No centers yet" matches the ConsoleShell header label, not the list card (stays green if the label is kept); [Certain] `centers-query.test.ts:250` forces the AC-A19 probe into lib/centers-query.ts; [Certain] no packages/** or apps/mobile change, fingerprint unchanged; [Likely] psql from Playwright is available in the web e2e job (job already runs psql on 127.0.0.1:54322); [Likely] guest day-close only reachable via `private.close_stale_visits` as owner (revoked from service_role); [Uncertain] µs handling of Date.parse (pinned by vt)
- Next: owner — spec gate (A-1..A-6, UX-1..UX-5, T-A1..T-A10); architect — T-A1/T-A2/T-A3/T-A8; designer — T-A4 copy; then planner writes plan steps and fast-lane batches

#### architect · spec 08-A reconciled · 2026-12-16
- Read: CLAUDE.md, architecture.md (D-57, D-59, D-30), plan.md (owner standing instruction 11:47, tester handoff), intent.md l.60–70, spec-08a.md, ux-08a.md (§0.6, §1b–§1f, §2 footnote l.164, §3c, §9, UX-AC-A31/A32), `packages/domain/src/queue.ts:49–50`, `apps/web/app/console/audit/page.tsx:19–30,105–113`, `apps/web/lib/tv-board-logic.ts`, `apps/web/playwright.config.ts:4–5`, `.github/workflows/ci.yml:215–256`
- Produced: spec-08a.md technical sections only (Test strategy and ux-08a.md untouched): Decisions table D1–D9 as "owner default (16 Dec 11:47)"; AC-A1 (UX-3/D8) and AC-A9 (UX-4/D9) no longer conditional; planner (b) "Refresh now" / counts "Refresh", (c) no local ticking, (e) unreadable timezone → error (audit citation corrected), (f) sparse buckets + UI gap fill (`hourRows`), (g) `queued_at` bucketing + footnote, (h) offline pause in FR-4; Conflicts item 1 quote fixed; new API §1b `queue-monitor-logic` (T-A2), §2.8 `data-ms` (T-A1), §6 `service-day.ts` + §7 `ops-format.ts` (T-A3); stale inclusive `≥ 60_000` via web-local `monitorIsStale` (T-A7); psql helper confirmed with no CI change (T-A8); settings e2e all local (T-A6); UUID rule (T-A10)
- State: done (draft, reconciled; for the owner spec gate)
- Assumptions: [Certain] `ubuntu-latest` web e2e job already runs `psql` on 127.0.0.1:54322 before Playwright; [Certain] `pollIsStale` is strict `>` and stays unchanged; [Likely] `navigator.onLine` is reliable on the console's desktop browsers
- Next: tester — align Test strategy §3 rows A4 (boundary 59,999 not stale / 60,000 stale) and A7 (invalid timezone → null/error, not `Asia/Kolkata`) and §11; then planner — plan steps and fast-lane batches

#### tester · spec 08-A Test strategy aligned with reconciled spec · 2026-12-16
- Read: CLAUDE.md, architecture.md (Test paths), this log (architect reconciliation), spec-08a.md at 7d4484a (ACs, FR-2/FR-4/FR-5, API §1–§7, decisions D1–D9, answers to T-A flags), ux-08a.md (UX-AC-A9, A31–A33, §1 refresh copy).
- Produced: spec-08a.md "Test strategy" only. §1: new `lib/service-day.test.ts`, ops-format boundaries per API §7, daily-counts adds `hourRows`/`countsDays`, queue-monitor-logic covers every API §1b export, `local-sql.ts` guard per architect (constant URL, `SUPABASE_URL` 127.0.0.1/localhost, `WP_BASE_URL` unset or localhost, `isLocalStack()` skip for L tests, guard unit cases). §3: A1 (`waitingMs`, no local ticking), A3 ("Refresh now", §1b cadence/manual/hidden/timeout/stop rows; counts "Refresh", no auto-refresh), A4 (inclusive `monitorIsStale`: 59,999 not stale / 60,000 stale; offline pause), A5/A6 (`classifyLiveResponse`, `parseLiveBody`), A7 (invalid/empty timezone → null + error card, no `Asia/Kolkata`), A11/A12 (sparse buckets, `hourRows`, `queued_at` bucket, footnote), A15–A17 pw N → L. §3a: A9 offline, A14/21/26 settings axe L, A23/A24 L, new A31–A33. §5 settings all L; §8 `pollIsStale` not used; §10/§12 service-day + guard; §11 T-A1/2/3/6/7/8 marked answered. Nothing loosened.
- State: done (draft; for the owner spec gate)
- Assumptions: [Certain] no existing-test change beyond O-4 #1/#3; [Likely] `page.clock` can step 59,999 ms vs 60,000 ms reliably for the stale line (vt is the authoritative boundary test); [Likely] ops-format examples (59,500 ms → "1 min", 1/200 → "1%") match UX §0.6 rounding as written in API §7.
- Next: planner — plan steps and fast-lane batches (W1 now includes service-day); then tester writes W1 tests.

#### planner · plan 08-A draft · 2026-12-16
- Read: CLAUDE.md (D-44 fast lane, never-batched list, testability IDs, verifier checklists), architecture.md (Test paths, D-27, D-30, D-57, D-59, D-62), roadmap.md (07 holds both locks), intent.md, spec-08a.md in full (AC-A1..A21, FR-1..8, API §1–§7, Test strategy §1–§13, D1–D9, proposed architecture changes, risks), ux-08a.md §5–§7, this log, 07-B plan-07b.md on main (format, L-1..L-6, B14–B16), code facts at c9d98fc (nav.ts, centers-query.ts, CentersTable.tsx, centers/console pages, supabase-server.ts `ConsoleAction`, `Modal.nextKey`, `@wp/web` package name, ci.yml job names)
- Produced: `plan-08a.md` (Status: draft): hard limits, Files that change (source + tests), Migrations none, lock handling of the 8 proposed architecture changes (applied after merge + B16, never on this branch), Steps A0–A20, batches W1a (A2–A6), W1b (A7–A8), W2b (A11–A12), singles A1/A9/A10/A13/A16/A18, parallelism, risks, Proof of done (AC-A1..A21 + UX + smoke + metric 5), decisions P-A1..P-A10, cut list, owner rulings R-1..R-3
- State: done (draft; awaiting architect + tester check, then owner plan gate)
- Assumptions: [Certain] no `packages/**`/mobile/supabase/.github change needed; [Likely] `local-sql.ts` is test-only and local-only but kept single with two tester sessions (CLAUDE.md DB-URL rule, L-5); [Likely] P-A3/P-A5 helper names (`loadCentersList`, `parseShowInactive`, `loadCenterTimezone`) are acceptable additions to the spec API; [Uncertain] 07 B15/B16 dates (17 Dec) drive Day 1 and the merge
- Next: architect — check P-A3..P-A6 against the spec API and the lock table; tester — check step reds and the per-step split of `ops-pages.test.ts` / `ops-a11y.spec.ts`; owner — plan gate (R-1..R-3); A0 after 07 B15

#### architect · plan 08-A review · 2026-12-16
- Read: CLAUDE.md, architecture.md (locks, D-30, D-43, D-56/57/59/62, grants, Test paths), roadmap.md, plan-08a.md at 936be76, spec-08a.md (approved), ux-08a.md §4/§6, code facts (centers-query.ts, CentersTable/pages, supabase-server.ts `ConsoleAction`, access.ts, `@wp/domain` `OrderState`, `Modal.nextKey`), origin/main c55bbf7, `volume-timing.test.sh` claims method
- Produced: plan-08a.md "Architect review" (verdict: approve with changes) + step fixes (R-1 Day 1 = 16 Dec and A0 without B15 gate, R-2/R-3 owner defaults recorded, A0 rewrite, A16 diff base fix, A14 guard/claims, A12 retry/toggle hrefs, A6 `inactiveExist` semantics, A9 `OrderState`); spec-08a.md API §8 (P-A3..P-A6 accepted, one-line notes)
- State: done (owner plan gate still pending; nothing marked approved)
- Assumptions: [Certain] no step crosses the schema or architecture lock; [Certain] `origin/main...HEAD` after A15 is the correct Hard-limits base; [Likely] volume centers may lack menu/staff rows for A14, created inside the rolled-back transaction; [Likely] no existing e2e follows the new nav links
- Next: tester — check step reds; owner — plan gate; orchestrator — A0 today (merge main, BASE_08A, restricted-paths diff)

#### orchestrator · plan gate + A0 · 2026-12-16
- Read: plan-08a.md (942eaa2), spec-08a.md (approved c9d98fc)
- Produced: plan-08a.md Status approved (owner default, standing instruction 16 Dec 11:47 + "start build today after spec"); A0 ticked.
- A0 result: origin/main = c55bbf7 (#121 07-B) is already an ancestor of the branch, so the merge was a no-op; **BASE_08A = c55bbf7e513f37364233ff6e9933fdcecdd37277**. Restricted-paths diff (origin/main...HEAD over packages, apps/mobile, supabase, .github, lockfile, package.json files, tsconfig*, eslint.config.mjs, playwright.config.ts, sdlc/product) = 0 files. Docs-only so far.
- State: done
- Next: tester — A1 (`e2e/test-utils/local-sql.ts` + `lib/local-sql-guard.test.ts`, two tester sessions per L-5); in parallel a tester drafts W1a (A2–A6) tests in a separate worktree, pushed only after A1 is ticked (N-6).

#### tester (session A) · A1 red · 2026-12-16
- Read: CLAUDE.md, architecture.md (Test paths, D-44), plan-08a.md A1 + L-5, spec-08a.md Test strategy §1 and T-A8, `lib/tv-board-logic.test.ts` (load() precedent), `vitest.config.ts`
- Produced: `apps/web/lib/local-sql-guard.test.ts` (new, 8 cases, names `local-sql guard: …`), commit ad3ee36 (`test:`). `node:child_process` module-mocked; console log/info/warn/error/debug spied; env SUPABASE_URL/WP_BASE_URL saved and restored per test; `vi.resetModules()` per test. Module loaded through `load()` with the non-literal specifier `@/e2e/test-utils/local-sql` (a bare relative non-literal specifier resolves from the Vite root, not the test file, so it would never go green). Local: `pnpm --filter @wp/web test` 8 failed / 643 passed; `pnpm lint` and `pnpm --filter @wp/web typecheck` clean.
- Red (CI run **49738007509**, job `unit` 153219745646, failure): every case fails in `load()` (l.27) with `Cannot find package '@/e2e/test-utils/local-sql'` (helper not written yet; Vite reports an unresolved alias path as "package"):
  - `local-sql guard: hosted SUPABASE_URL → localSql throws, isLocalStack() false, execFileSync never called` — helper missing
  - `local-sql guard: WP_BASE_URL=https://… with a local SUPABASE_URL → …` — helper missing
  - `local-sql guard: look-alike http://127.0.0.1.evil.test:54321 → …` — helper missing
  - `local-sql guard: SUPABASE_URL unset → …` — helper missing
  - `local-sql guard: https scheme on a loopback host → …` — helper missing
  - `local-sql guard: http://localhost:54321 + WP_BASE_URL unset → isLocalStack() true` — helper missing
  - `local-sql guard: http://127.0.0.1:54321 + WP_BASE_URL=http://localhost:3000 → isLocalStack() true` — helper missing
  - `local-sql guard: accepted call runs psql with the constant URL, no shell, returns stdout, prints nothing` — helper missing
- Contract pinned for session B (all from plan A1 / spec §1): refusal message matches `/local-sql: refused \(not a local stack\)/`; refusal → `isLocalStack()` false, no `execFileSync` call, no console output; accepted call → `execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:54322/postgres', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql], opts)` with no truthy `shell`, returns stdout unchanged, prints nothing. Env must be read at call time or module load (both work: modules reset per test).
- State: done (red confirmed for the expected reason)
- Assumptions: [Certain] red reason is the missing helper only (all other 26 web files pass); [Likely] the two extra refusal cases (SUPABASE_URL unset, https loopback) and the second accept case (127.0.0.1 + WP_BASE_URL=http://localhost:3000) follow directly from the spec §1 rule; [Likely] the accepted-call case is within §1 (exact psql argv is in plan A1 session B)
- Next: tester session B (a different session, L-5) — write `apps/web/e2e/test-utils/local-sql.ts`; then full green run; verifier per *script/CI* checklist. testIDs: none.

#### architect · W1a API rulings · 2026-12-16
- Read: spec-08a.md API §3/§4/§6/§7/§8, ux-08a.md §0.6, tester W1a draft `lib/ops-format.test.ts` (wp-08-w1a 82e49c7), `apps/mobile/src/lib/queue.ts:43`, `apps/web/lib/supabase-server.ts`, `apps/web/lib/centers-query.ts`
- Produced: spec-08a.md API §9 (8 rulings): `formatHourBucket` 0 → "12–1 am", 11 → "11 am – 12 pm", 12 → "12–1 pm"; `formatWaitStat` round to the second once, then truncate (1 h 12 min 40 s → "1 h 12 min"); `formatPercent` `Math.round(part*100/whole)` (29/200 → "15%"); `settingsError` first invalid field in order staff, tv, linger; `centerHour` accepts PostgREST microsecond + offset text; `loadPlatformSettings` exactly `select(3 cols).maybeSingle()`, no abortSignal; `parseShowInactive` strict; `loadCentersList` keeps the existing sort
- State: done
- Assumptions: [Certain] the 05 settings read has no per-call signal (limit = mobile global `timedFetch`, D-53); [Certain] no web console server read sets a time limit; [Certain] percent formula equals the integer half-up form for whole ≤ 5,000 (checked); [Likely] the tester's existing W1a cases already match rulings 2 and 3
- Next: tester — align W1a tests to API §9, push after A1 is ticked

#### architect · W1b API rulings · 2026-12-16
- Read: spec-08a.md API §1/§1a/§1b, tester W1b draft `lib/queue-monitor-query.test.ts`, `lib/queue-monitor-logic.test.ts` (wp-08-w1b bcfbdc5, unpushed)
- Produced: spec-08a.md API §9 items 9–16. (9) a thrown builder → null → 503. (10) `queuedAt` is passed through and sorted by code-unit string order, then token. (11) `parseLiveBody` returns exactly the `LiveBody` keys, with `ok` and unknown keys stripped. (12) `parseLiveBody` also rejects a row in the wrong list, a token outside 1–9999 and `open` counts that disagree with the rows. (13) after `stop()` the state is unchanged and onChange is not called. (14) the poller starts offline when `isOnline()` is false at creation: no read, stale wake-up armed. (15) one shared `AbortSignal.timeout(8_000)` per `loadQueueMonitor` call. (16) the visits select string is matched exactly.
- State: done
- Assumptions: [Likely] PostgREST emits `timestamptz` as UTC `+00:00` on Supabase (no role-level TimeZone in our migrations); [Certain] Postgres trims trailing fractional zeros, so code-unit order = chronological order for one offset; [Certain] the server builds `open` from uncapped rows, so a mismatch means a bad body
- Next: tester — test changes for rulings 11 (exact return, extra keys dropped), 12 (three rejection cases), 14 (offline-at-creation test), 15 (exactly one timeout call, same signal on every request); rulings 9, 10, 13, 16 need no change; then push and confirm red

#### tester (session B, L-5) · 08-A A1 `local-sql.ts` · 2026-12-16
- Read: CLAUDE.md, architecture.md (Test paths, D-43 guard style), plan-08a.md A1 (session B), spec-08a.md Test strategy §1 / T-A8, the session A handoff, `apps/web/lib/local-sql-guard.test.ts` (not edited)
- Produced: `apps/web/e2e/test-utils/local-sql.ts` (commit 2a8361f): `isLocalStack()` (anchored `^http://(?:127\.0\.0\.1|localhost):\d{1,5}/?$` on `SUPABASE_URL`; `WP_BASE_URL` unset or `http://localhost…`), `localSql(sql)` (throws `local-sql: refused (not a local stack)` before any spawn; `execFileSync('psql', [literal 127.0.0.1:54322 URL, '-X','-A','-t','-v','ON_ERROR_STOP=1','-c', sql], { encoding: 'utf8' })`, no shell, returns stdout, no logging); header says test-only, local-only. Local: `pnpm --filter @wp/web test` 651/651 (guard file 8/8), lint 0, typecheck 0.
- State: done. **Green proof: CI run 49739766196** on 097582b (my 2a8361f + docs-only architect commits aa65cbf, 097582b; code tree unchanged), every job success: what changed, lint, typecheck, unit, build, scripts volume 1/2 and 2/2, db, functions, web e2e, evidence summary. Red: session A run 49738007509. Run 49738451285 (2a8361f) was cancelled by concurrency; run 49738543691 (aa65cbf) was cancelled too, after its web e2e failed in `playwright install --with-deps` (apt 403 from packages.microsoft.com, an infrastructure fault; no test ran). Nothing was re-run.
- Assumptions: [Certain] the URL is a literal and the guard runs before `execFileSync`; [Likely] `psql` is on PATH in the web e2e job (spec T-A8, architect); [Uncertain] the packages.microsoft.com 403 may come back on later runs (runner image, not our code)
- Next: verifier — A1 (*script/CI* checklist: guard before spawn, literal URL, no env read for the URL, no output printed, session A ≠ B; red 49738007509, green 49739766196); testIDs: none

#### verifier · A1 · 2026-12-16 (recorded by orchestrator)
- Read: red run 49738007509 (ad3ee36, unit), green run 49739766196 (097582b = 2a8361f + docs only), diff c55bbf7...31c02d6
- State: **PASS** — 8/8 `local-sql guard:` cases red on `Cannot find package '@/e2e/test-utils/local-sql'`; green run all 11 jobs; code files only the two A1 test paths; sessions A (ad3ee36) ≠ B (2a8361f), both `test:`; guard before spawn, literal DB URL, anchored regex, no output, no shell, no secret. Infra note: 49738543691 web e2e failed at `playwright install --with-deps` (apt 403 packages.microsoft.com), superseded, not product.
- Orchestrator: A1 ticked. Process note: docs-only pushes during a step's CI run cancel it (concurrency group); from now on spec/plan rulings are committed locally and pushed together with the next code push.
- Next: tester lands W1a (A2–A6) tests (82e49c7 + 39ef146) and records the red run.

#### tester · W1a (A2–A6) red · 2026-12-16 (red recorded by orchestrator from the tester's local report)
- Produced: 81c88fe + 3486154 (`test:`; tests drafted in `08-w1a-draft`, cherry-picked unchanged).
- Red run **49741907186** (3486154), `unit`: apps/web 5 files failed, 26 passed; domain 14 passed. 98 failing cases, matching the local count:
  - `lib/ops-format.test.ts` 21 — `Cannot find package '@/lib/ops-format'`
  - `lib/service-day.test.ts` 23 — `Cannot find package '@/lib/service-day'`
  - `lib/platform-settings.test.ts` 26 — `Cannot find package '@/lib/platform-settings'`
  - `lib/console-nav.test.ts` 10 — assertion diff: Queue and Settings still `soon` (O-4 #1 edit, l.11/14/24/33 only)
  - `lib/centers-active.test.ts` 18 — 17 × `loadCentersList`/`parseShowInactive` is not a function, 1 × no `eq('is_active', true)`; 3 pins green on arrival
- testIDs: none.
- Next: builder W1a code (432f54e, pre-drafted) → full green run → verifier.
#### architect · A9 API rulings · 2026-12-16
- Read: spec-08a.md API §2/§8/§9, tester A9 draft `apps/web/lib/daily-counts.test.ts` (wp-08-a9 8a6d3b5, unpushed), `apps/web/vitest.config.ts`, root `.gitignore`
- Produced: spec-08a.md API §9 items 17–22: (17) no `abortSignal` on the counts loaders (ruling 6; server render, no poller); (18) a thrown builder → null in both loaders, page shows the couldn't-load card; (19) an out-of-window `day` is trusted (caller passes `parseCountsDay`), no re-check, no fallback; (20) `serviceDay` = D, `days` = `countsDays(T)` with T from the same centers read; (21) no defensive rule for two credit-backs on one visit (unique index); (22) `apps/web/.vitest/` comes from a local `--outputFile` run, not 08-A scope; maint note for `.gitignore`
- State: done (committed locally, not pushed; the orchestrator pushes it with the next code push)
- Assumptions: [Certain] no repo config writes `.vitest/`; [Certain] the A9 test computes T inside `loadDailyCounts` (l.699) with one centers request (l.673); [Likely] a midnight race between the page's T and a loader re-check is the only behaviour difference ruling 19 avoids
- Next: tester — test changes for rulings 17 (no `abortSignal` on every request) and 18 (rejection cases + an unexpected-request check that does not rely on a rejection, since the loaders now swallow them); rulings 19–21 need no change; then push and confirm red
#### builder · W1a fix attempt 1 · 2026-12-16 — blocker resolved by planner (plan-08a.md P-A11)
- Read: CI run 49742248572 (`/tmp/w1a-green.log`, web e2e 2 failed / 326 passed), `components/console/nav.ts`, `ConsoleShell.tsx`, plan-08a.md A5/A10/A13 + "Files that change", `e2e/console-shell.spec.ts:278`, `e2e/members.spec.ts:182`
- Diagnosis [Certain]: A5's Queue/Settings nav links render as `next/link` in `ConsoleShell.tsx` (default prefetch). In production Next 16.4.6 the viewport prefetch of `/console/queue?_rsc=…` and `/console/settings?_rsc=…` gets a 404 whose response body the router never consumes, so Chrome never reports `loadingFinished` and Playwright's `networkidle` never settles. These are the only two `networkidle` waits in `apps/web/e2e`, and both failed. Local repro (scratch Next 16.4.6 app with the repo's own `next`, `next build` + `next start`, Chrome via playwright-core, then deleted): links to two missing routes → `RES 404` for both prefetches, no `requestfinished`/`requestfailed`, `networkidle` times out after 15 s; the same app without those links reaches `NETWORKIDLE` at 780 ms. The server closes the 404 responses at once (curl: 4281 B in 28 ms), so the hang is on the client. No loop and no repeated requests.
- Produced: nothing. Not fixable within W1a's files: the only W1a-file fix would be reverting A5 in `nav.ts`, and `console-nav.test.ts` (A5 describe) pins Queue/Settings as links.
- Options for planner:
  (a) **Move A5 out of W1a and land it with A13** (or after A10 + A13, when both routes exist): revert the nav entries in be69631 now; the A5 describe in `console-nav.test.ts` would be red until then, so W1a needs a re-batch: the tester parks or moves the A5 test change with A5 (the builder cannot touch the test). Cleanest: no product change outside plan.
  (b) **Add `prefetch={false}` to the nav `<Link>` in `ConsoleShell.tsx`** (one attribute; needs that file added to Files that change for A5). It changes prefetch for every console nav link, permanently, unless limited to Queue/Settings (would need a per-item flag in `nav.ts`, which changes the nav contract). Small UX cost (no prefetch on nav).
  (c) Keep W1a as is and accept a red web e2e until A10 + A13 land. Not recommended: the batch rule needs a full green run of its last commit.
  Builder recommends (a).
- Assumptions: [Certain] once `/console/queue` and `/console/settings` exist (A10, A13), the prefetches return 200 and finish (the control run's staff prefetch did); [Likely] the 404-body behaviour is a Next 16 router detail, so any future Link to a missing route will break `networkidle` the same way
- Next: planner — choose (a), (b) or a re-sequence; then tester (for (a): A5 test placement) and builder
#### planner · W1a blocker → A5 nav split · 2026-12-16
- Read: CLAUDE.md, architecture.md, plan-08a.md (A5, A10, A13, Files that change, Ordering, architect review), spec-08a.md §2 l.372, §3 A20 row, §9 #1; ux-08a.md UX-AC-A1; builder W1a fix attempt 1 (above); `nav.ts` and `console-nav.test.ts` vs `origin/main`; `ConsoleShell.tsx` (nav `Link`, `aria-current`); worktree `wp-08-a10` (no A10/A13 tests drafted); grep of `apps/web/e2e` + `apps/web/lib` for Queue/Settings pins (none outside `console-nav.test.ts`)
- Produced: plan-08a.md amended: A5 = MOVED, not done (unwind steps in the step text); A10 gains the Queue nav half (O-4 #1 part 1, describe "console nav: Queue (08-A A10…)", nav click + `aria-current` pw case, `nav.ts` Queue entry); A13 gains the Settings nav half (O-4 #1 part 2 = spec §9 #1 final text, describe "console nav: Settings (08-A A13…)" with the full label lists, CA-no-Settings + PA-0-centers pw cases, `nav.ts` Settings entry); W1a = A2, A3, A4, A6; Ordering, Files that change, Proof of done (AC-A20, UX-AC), sizes, estimate updated; Decision P-A11; Risk 11 (a `<Link>` to a missing route breaks `networkidle`); Deviations entry. Blocker line above cleared.
- Unwind (in order; may share one push): (1) builder `build:` — `nav.ts` back to `origin/main` (Queue/Settings links out, two `soon` rows back; diff vs main empty). (2) tester `test:` — `console-nav.test.ts` back to `origin/main` (O-4 #1 edits l.11/14/24/33 and the "Queue and Settings" describe moved to A10/A13, not loosened). (3) new full green run on that head → verifier → tick A2, A3, A4, A6. Red evidence stays 49741907186 (minus the 10 console-nav cases, moved with A5). A5 never ticked.
- State: done (blocker resolved; nothing approved)
- Assumptions: [Certain] cause = prefetch of missing routes (builder repro, run 49742248572); [Certain] no A10/A13 test exists yet; [Likely] the two-part O-4 #1 edit stays within the owner's O-4 #1 ruling (same lines, same end text; owner may reverse → whole A5 with A13); [Likely] the intermediate nav (Queue link, Settings still `soon`) keeps every `console-shell.spec.ts` pin and 07's Audit-log cases green (tester L-1 sweep at A10 confirms); [Uncertain] whether the A13 CA-no-Settings pw case belongs in `console-settings.spec.ts` (N) or elsewhere: tester's choice of file, the assertion is fixed
- Next: builder (unwind 1) + tester (unwind 2), one push when no CI run is in flight on the branch; then verifier on the new green run for W1a
#### builder + tester · W1a A5 unwind (P-A11 steps 1–2) · 2026-12-16
- Read: CLAUDE.md, architecture.md, plan-08a.md A5 "MOVED" + P-A11, planner handoff above; `git diff origin/main` of `nav.ts` and `console-nav.test.ts`
- Produced: step 1 (builder) **a160d48** `build:` — `apps/web/components/console/nav.ts` back to `origin/main`. Step 2 (tester) **eb17e41** `test:` — `apps/web/lib/console-nav.test.ts` back to `origin/main` (`git checkout origin/main -- …`); `git diff origin/main` of both files is empty. These are A5's own unfinished-step tests, moved to A10 and A13, not loosened (owner standing rule).
- Local: `pnpm --filter @wp/web test` 742/742 pass; `pnpm lint` exit 0; `pnpm typecheck` exit 0 (web + mobile). Not pushed.
- State: W1a = A2, A3, A4, A6, now awaiting a new full green run on this head and the verifier. Red evidence stays run **49741907186**; its 10 `lib/console-nav.test.ts` failures moved with A5 (they will be re-earned as red by the A10 and A13 nav describes). The other 88 red cases (ops-format 21, service-day 23, platform-settings 26, centers-active 18) are W1a's red.
- Spec note: spec-08a.md §2 l.372 names a single console-nav describe; per P-A11 it is now two — "console nav: Queue (08-A A10…)" and "console nav: Settings (08-A A13…)". The spec text needs the architect's touch (not a tester path).
- Assumptions: [Certain] both files equal `origin/main`; [Certain] no other test pins Queue/Settings as links (planner grep); [Likely] the new run's web e2e `networkidle` waits settle again with no link to a missing route
- Next: orchestrator pushes (no CI run in flight on the branch) → full green run → verifier for W1a (red 49741907186 minus the 10 moved cases); testIDs: none

#### verifier · W1a (A2, A3, A4, A6) · 2026-12-16 (recorded by orchestrator)
- Red run 49741907186 (3486154) unit: ops-format 21, service-day 23, platform-settings 26 (missing module), centers-active 18 (17 not-a-function, 1 assertion diff; 3 pins green); the 10 console-nav reds belong to moved A5. Green run **49745592164** (5b06288): all 11 jobs. 49742248572's networkidle cause gone (nav.ts and console-nav.test.ts = main). Diff scope ⊆ plan; role separation per commit OK; no test weakened; API §6–§9 rulings 1–8 spot-checked.
- State: **PASS**. Orchestrator: A2, A3, A4, A6 ticked; A5 stays MOVED (P-A11).
- Next: tester lands W1b (A7–A8) tests (drafted bcfbdc5 + 505da13) with the A10 UX/API rulings (589213a design, 976ebcc arch) in the same push; red run recorded from the unit job.
#### architect · A10 API rulings · 2026-12-16
- Read: CLAUDE.md, architecture.md, plan.md (P-A11 planner + unwind handoffs), plan-08a.md P-A11, spec-08a.md API §1a/§1b/§5/§9 and Test strategy §1 l.372, ux-08a.md §1 footer; `apps/web/app/console/actions.ts:1,24–25`, `lib/stale-notice.ts:6`, `e2e/test-utils/admin-db.ts:169–181`, `e2e/audit-log.spec.ts:142–150,334`, M `20261201000001_centers_roles.sql:20`, M `20261201000003_admin_functions.sql:14`
- Produced: spec-08a.md API §9 items 23–26: (23) upper-case `?center=` is a valid UUID (console `isUuid` regex is `/i`), compared unnormalised with `===` at rows 4–5 → **403 `center_unavailable`**, loader not called; route declares the same regex locally (`actions.ts` is `'use server'`); (24) throwaway centers get the column default `Asia/Kolkata`, so the footer assertion is sound (condition: own center, no timezone change); (25) l.372 is the tester's Test strategy section, left as is; §5 is the end state, landing in A10 (Queue) and A13 (Settings); (26) dropping the nameless-409 copy needs no `classifyLiveResponse` change (a nameless 409 already → failed; row 5 always sends a name)
- State: done (committed locally, not pushed)
- Assumptions: [Certain] `isUuid` is case-insensitive; [Certain] `createThrowawayCenter` omits `timezone`; [Likely] PostgREST returns uuid ids in lower case, so an upper-case id never equals an `access.centers` id; [Uncertain] designer's final ruling on the nameless 409 (26 covers both outcomes)
- Next: tester — pin the upper-case case to exactly 403 (ruling 23) and keep one malformed case at 400; optional 409-without-name → failed row (26); record the two nav describe names in the handoff (25); then builder for A10

#### tester · W1b (A7–A8) red · 2026-12-16 (recorded by orchestrator from the tester's local report)
- Produced: 1e4ef00 + e2a1103 (`test:`, drafted bcfbdc5 + 505da13, cherry-picked unchanged); same push carried the A10 rulings (d31b756 arch §9 23–26, ea031bb design ux §11).
- Red run **49747755598** (ea031bb), `unit`: apps/web 2 files failed, 31 passed; domain 14 passed. 140 failing cases, matching local: `lib/queue-monitor-query.test.ts` 33/33 and `lib/queue-monitor-logic.test.ts` 107/107, every case on `Cannot find package '@/lib/queue-monitor-query'` / `'@/lib/queue-monitor-logic'` from its own `load()` (the log shows the first occurrence per case; source-scan case also via `load()`).
- testIDs: none.
- Next: builder W1b code (pre-drafted d3cfa33) → full green run → verifier.

#### verifier · W1b (A7, A8) · 2026-12-16 (recorded by orchestrator)
- Red run 49747755598 (ea031bb) unit: query 33/33, logic 107/107 on missing module only. Green run **49747967185** (103f7eb): all 11 jobs. Diff scope ⊆ plan; build commit source-only, test commits test-only; tests unchanged red→HEAD; rulings 9–16 spot-checked. Untested builder choices (onOnline reads once while hidden; onChange at read start) do not conflict with §1b; architect may tighten the first later (non-blocking).
- State: **PASS**. Orchestrator: A7, A8 ticked.
- Next: tester lands A9 tests (drafted 8a6d3b5 + deb8b3d); red run from `unit`.

#### tester · A9 red · 2026-12-16 (recorded by orchestrator from the tester's local report)
- Produced: daily-counts.test.ts (drafted 8a6d3b5 + deb8b3d, cherry-picked unchanged).
- Red run **49750219228** (3983e54), `unit`: apps/web 1 file failed, 33 passed; domain 14 passed. `lib/daily-counts.test.ts` 103 failed (all on `Cannot find package '@/lib/daily-counts-query'` from `load()`; log shows the first occurrence per case), 1 passing by design (fixture self-check, never loads the module).
- testIDs: none.
- Next: builder A9 (pre-drafted baa5ff8) → full green run → verifier.

#### verifier · A9 · 2026-12-16 (recorded by orchestrator)
- Red run 49750219228 (3983e54) unit: daily-counts.test.ts 103 failed on `Cannot find package '@/lib/daily-counts-query'` only, 1 fixture self-check green by design. Green run **49750432715** (6b70723): all 11 jobs. Diff scope ⊆ plan; roles per commit OK; test unchanged red→HEAD; API §2 and rulings 17–22 spot-checked (nearest rank, queued_at hour buckets, distinct credit-back visits, guest by kind, exact embed, paging bounds, no abortSignal, rejection → null, no tz fallback, serviceDay = D).
- State: **PASS**. Orchestrator: A9 ticked.
- Owner decision 16 Dec (chat): the tester may add `adoptedInFlight: false` to the A8 `baseState()` helper in `queue-monitor-logic.test.ts` (one line, stricter, needed by §9 27 in A10).
- Next: A10 lands (tests + rulings, then build) when its local build is green.
#### builder · A10 (pre-draft) · 2026-12-16
- Read: CLAUDE.md, architecture.md, plan-08a.md A10/P-A11/Risk 11, ux-08a.md §1, §5, §7, §11, spec-08a.md heading list; A10 tests at 76007f2 (`ops-pages.test.ts`, `queue-monitor-states.spec.ts` l.117–135 and l.432–457, `test-utils/ops.ts`).
- Produced: nothing in source (stopped before code, as instructed for this case).
- State: blocker resolved by planner 16 Dec (P-A12: option (a), `prefetch={false}` on the counts tab link; see planner handoff below)
- Assumptions: [Certain] the test asserts the counts href at A10; [Likely] `prefetch={false}` on an App Router `Link` sends no prefetch request in Next 16 (same reason the audit page uses it); [Uncertain] whether the verifier accepts (a) without a planner note.
- Next: planner decides (a)/(b)/(c); then builder builds A10.

#### planner · A10 blocker → counts-tab link (P-A12) · 2026-12-16
- Read: CLAUDE.md, architecture.md, plan-08a.md (A10, A11, Risk 11, P-A11, Deviations); builder A10 blocker above; `queue-monitor-states.spec.ts` l.117–135, l.432–457; `ops-pages.test.ts` (`QueueTabs` cases); `AuditLogTable.tsx:74`, `audit/page.tsx:170–216` (`prefetch={false}`); grep `networkidle` in `apps/web/e2e` (only `console-shell.spec.ts`, `members.spec.ts`; neither opens `/console/queue`) and in the A10 specs (none)
- Produced: plan-08a.md amended: A10 `QueueTabs` interface (the "Daily counts" `Link` carries `prefetch={false}`); A10 verifier line = Risk 11 rule with one named exception for that `href`, under four conditions (only unresolved href, `prefetch={false}`, rendered only on `/console/queue`, no A10 `networkidle` wait); A11 verifier closes the exception (counts route exists, link resolves, no unresolved href on the branch; `prefetch={false}` stays and is not a finding); Risk 11 mitigation names the exception; Decision P-A12 (options, evidence, keep `prefetch={false}` after A11); Deviations entry. Blocker line above cleared.
- Decision: **(a)**. (b) means a throwaway placeholder page with no tests of its own; (c) means the tester re-editing its own A10 red tests and markup that differs from the design for one step. Neither is stronger than (a).
- State: done (blocker resolved; nothing approved)
- Assumptions: [Certain] no A10 spec and no spec that opens `/console/queue` waits for `networkidle`; [Likely] `prefetch={false}` on an App Router `Link` in Next 16.4.6 sends no viewport or hover prefetch (same reliance as the audit page); [Certain] A10 is never merged without A11 (A18 comes after W2b); [Likely] keeping `prefetch={false}` after A11 costs only one round trip on click
- Next: builder builds A10 (no test change needed; tests at 76007f2 stand); verifier applies the A10 exception and A11 closes it

#### builder · A10 · 2026-12-16
- Read: plan-08a.md A10 (P-A11, P-A12), spec-08a.md API §1, §1a, §1b, §5, §9 rulings 9–26, Test strategy §5, §13; ux-08a.md §0, §1a–§1f, §5, §7, §11; A10 tests at 76007f2.
- Produced: `apps/web/app/console/queue/live/route.ts` (7 rows in order, local case-insensitive UUID regex, no-store, no CORS), `app/console/queue/page.tsx`, `components/console/{QueueMonitor,QueueCounterTable,QueueTabs,GuestTag}.tsx`, Queue link in `nav.ts` (Settings stays `soon`), 08-A lines in `docs/test-data.md`. testIDs exactly the spec §13 queue list. "Daily counts" `Link` has `prefetch={false}` (P-A12, the only unresolved href). Local: web vt 36 files / 1022 tests pass; lint 0; web typecheck 0; web build exits 0. Playwright not run (no DB).
- Deviations from plan: none in files. Interpretations: (1) "Refresh now" is disabled and reads "Refreshing…" only during a manual read; during an automatic read it stays enabled (a press is a no-op in the poller), so a focused button never gets disabled by an auto read (UX-AC-A12 focus); after a manual read focus is put back on the button if the browser dropped it. (2) Before hydration the status line formats the snapshot's `serverNow` (deterministic server/client markup); from mount on it shows `lastOkAt` (client clock), per designer ruling 1. (3) Tabs render only in the success state (plan: null → card; else tabs + monitor).
- State: done, committed locally (not pushed).
- Assumptions: [Likely] Chromium keeps or our refocus restores focus after the manual read; [Likely] hydration finishes before `nextLiveRead`'s 35 s of stepped page time runs out in CI; [Certain] no A10 spec waits for `networkidle`.
- Next: orchestrator pushes → full green run → verifier (P-A12 checks).

#### architect · A10 adopted read (spec §9 27) · 2026-12-16
- Read: CLAUDE.md, architecture.md, spec-08a.md API §1b and §9 rulings 13–26, ux-08a.md §1e/§1f/§12, `apps/web/lib/queue-monitor-logic.ts` (A8 code: `read`, `finish`, `refreshNow`), `queue-monitor-logic.test.ts` l.626–657 (A8 in-flight cases), `components/console/QueueMonitor.tsx` (busy and focus wiring), tester pw cases 86265dc (`queue-monitor-states.spec.ts`, 3 "UX §12 1" tests).
- Produced: spec-08a.md API §1b (`MonitorState.adoptedInFlight`, `refreshNow` comment, adoption behaviour line, announcement line) and §9 ruling 27 (options, decision, invariant, transition table a–j, component rule, test list). Commit `arch: 08-A adopted read (§9 27)`, local only.
- Decision: **(a)**, adoption in the poller. (b) rejected: the component cannot tell which state change belongs to the adopted read (offline, stale and online also emit mid-read), and it would duplicate `finish()`'s §1f choice in untested React.
- **For the planner: A10 "Files that change" gains `apps/web/lib/queue-monitor-logic.ts` (mod, §9 27) and `apps/web/lib/queue-monitor-logic.test.ts` (appended, tester).** A8 stays ticked; no A8 case is edited.
- State: done (nothing approved)
- Assumptions: [Certain] no existing logic case asserts the whole state with `toEqual` (grep: only `classifyLiveResponse` and headers), so adding a field breaks no case; [Certain] the A8 case "refreshNow twice during a held automatic read sends nothing more" checks `manualInFlight:false` before the presses and 1 fetch after, so it holds under (a); [Certain] the limit timer starts with the read, so an adopted read keeps its original 10 s deadline; [Likely] the existing keep-focus effect (keyed on `manualInFlight`) keeps focus for the adopted case as the pw case expects.
- Next: planner adds the two files to A10 → tester appends the vt rows (§9 27, list 1–10) to the A10 red commit and confirms red → builder: `queue-monitor-logic.ts` (field, `refreshNow` adopt branch, clear the flag in `read`/`finish`) and `QueueMonitor.tsx` (disabled / aria-disabled split) → full green run → verifier

#### builder · A10 adopted read (§9 27) · 2026-12-16
- Read: spec-08a.md API §1b and §9 ruling 27; ux-08a.md §12; architect handoff above; `queue-monitor-logic.test.ts` at 827a327.
- Produced: the §9 27 code (field in type + initial state, cleared in `read`/`finish`, `refreshNow` order stopped/offline → adopt → in flight → `read(true)`; `QueueMonitor` "Refreshing…" on `manualInFlight`, `disabled` on `!online || (manualInFlight && !adoptedInFlight)`, `aria-disabled="true"` on `adoptedInFlight && online`). Not committed: saved as a patch outside the repo, tree restored to 827a327.
- State: **Blocked - needs tester** (one red case is not satisfiable alongside another). With the patch, web vt = 1031 pass / 1 fail; lint 0; typecheck 0. The failing case is A8's `queue-monitor-logic.test.ts:528` "initial state: …", which asserts `expect(h.poller.state()).toEqual(baseState())` at l.531 and l.535; `baseState()` (l.240–253) has no `adoptedInFlight` key, so a state with `adoptedInFlight: false` is not equal (`toEqual` ignores only undefined-valued keys). New case (10) at l.1093 requires `adoptedInFlight` to be `false`, "not undefined", in that same initial state. Ruling 27's premise "no case compares the whole state with `toEqual`" does not hold for l.531/535. Options: (a) tester adds `adoptedInFlight: false` to `baseState()` (one line in its helper; restores both l.531/535 and every other `baseState` use; changes no assertion's meaning); (b) architect re-rules (e.g. the field absent when false, which contradicts case (10)). The builder sees no honest code-only fix (a non-enumerable property would game `toEqual` and is dropped by the poller's object spreads).
- Assumptions: [Certain] l.531/535 fail only on the missing key (the diff shows `+ "adoptedInFlight": false`); [Certain] the other 10 new cases and every other A8 case pass with the patch.
- Next: tester (option a) or architect; then builder re-applies the patch, runs vt/lint/typecheck/build and commits `build: 08-A A10 adopted read (§9 27)`.
- Resolved (tester, 16 Dec): option (a), owner OK in chat 16 Dec (relayed by the orchestrator): `baseState()` gains `adoptedInFlight: false`, plus the matching field in the test's local `MonitorState` copy (needed for typecheck; = spec API §1b); l.531/535 unchanged and now stricter. Blocker cleared; builder re-applies the patch.

#### tester · A10 red · 2026-12-16 (recorded by orchestrator from the tester's local reports)
- Produced (cherry-picked from the A10 drafts, unchanged): 2b2108e, 284fa31, 3875a78, 1b79aac, ba7e667 (`test:`) + rulings 1a59d4c (P-A12), 47ea9ee (ux §12), ebd5663 (§9 27).
- Red run **49756954540** (ba7e667):
  - `unit`: apps/web 4 files failed, 32 passed. `queue-live-route.test.ts` 25 (`Cannot find package '@/app/console/queue/live/route'`), `ops-pages.test.ts` 6 (`'@/app/console/queue/page'`), `console-nav.test.ts` 5 (Queue still `soon`), `queue-monitor-logic.test.ts` 11 (10 adopted-read cases + the A8 initial-state case after the owner-approved `baseState` field: `adoptedInFlight` undefined).
  - `web e2e`: 35 failed, 330 passed, 1 skipped; all 35 on the guard `08 queue page not built`. Smoke pins green.
- testIDs for the builder: `queue-row-{kind}-{token}`, `queue-count-tea|shake`, `queue-context-tea|shake`, `queue-empty-tea|shake`, `queue-refresh-status`, `queue-announcer`, `queue-refresh-line`.
- Next: builder A10 (9e7203c + 071b045) → full green → verifier (incl. P-A12's four conditions).
#### builder · A10 (both build commits: 9e7203c + adopted read) · 2026-12-16
- Read: plan-08a.md A10 (P-A11, P-A12, files incl. `queue-monitor-logic.ts` per §9 27); spec-08a.md API §1, §1a, §1b, §5, §9 rulings 9–27, Test strategy §5, §13; ux-08a.md §0, §1a–§1f, §5, §7, §11, §12; A10 tests at 7eb2a63.
- Produced: (1) 9e7203c — `app/console/queue/live/route.ts` (7 rows in order, local case-insensitive UUID regex, no-store, no CORS), `app/console/queue/page.tsx` (tabs only on success, §12 3), `components/console/{QueueMonitor,QueueCounterTable,QueueTabs,GuestTag}.tsx`, Queue link in `nav.ts` (Settings stays `soon`), 08-A lines in `docs/test-data.md`; "Daily counts" `Link` `prefetch={false}` (P-A12, the only unresolved href); testIDs exactly the spec §13 queue list. (2) `build: 08-A A10 adopted read (§9 27)` — `lib/queue-monitor-logic.ts`: `adoptedInFlight` (type, initial false, false in `read`, cleared in every `finish` branch), `refreshNow` order stopped/offline → adopt + one emit → in flight → `read(true)`; `QueueMonitor.tsx`: "Refreshing…" on `manualInFlight`, native `disabled` on `!online || (manualInFlight && !adoptedInFlight)`, `aria-disabled="true"` on `adoptedInFlight && online` (no other ARIA), busy presses go to the poller without touching the keep-focus flag; status time before hydration from `serverNow`, from mount `lastOkAt` (§12 2).
- Checks (local, at the adopted-read commit): web vt 36 files / 1032 tests pass (A8 cases unedited and green); `pnpm lint` 0; web typecheck 0; web build exits 0. Playwright not run (no DB).
- Deviations from plan: none (files ⊆ A10 list as amended by §9 27). The interim block (882f103, `baseState` lacking the field) was cleared by the tester's 7eb2a63 with owner OK.
- State: done, committed locally (not pushed).
- Assumptions: [Likely] focus stays on "Refresh now" after a manual read (refocus fallback if Chromium blurs the disabled button); [Likely] hydration completes before `nextLiveRead`'s stepped 35 s in CI; [Certain] no A10 spec waits for `networkidle`.
- Next: orchestrator pushes → full green run (CI `unit` + `web e2e`) → verifier (P-A12 four conditions, testIDs ⊆ list, ARIA only per UX §1/§12).

#### verifier · A10 · 2026-12-16 (recorded by orchestrator)
- Red run 49756954540 (ba7e667): unit 47 (route 25, ops-pages 6, console-nav 5, logic 11) and web e2e 35 (all on guard `08 queue page not built`), reasons as recorded. Intermediate failures 49758962729 (26 × faked rAF in `settleLive`) and 49763770624 (4 × axe under paused clock) were tester-helper faults, fixed in 1451fc5 + 65ae314 without weakening any assertion or timing. Green run **49766372857** (65ae314): all 11 jobs, web e2e 365 passed / 1 skipped (pre-existing 07 skip).
- Scope ⊆ A10 files; existing-test edits only the allowed three (owner-approved `baseState` field + type line; O-4 #1 part 1 l.11/14/24/33; 2 `@smoke` appends). Copy, D-30, payload (only the center UUID), testIDs exactly the list, ARIA per UX, Settings still `soon`. P-A12 four conditions hold. §9 27 implemented as ruled.
- State: **PASS**. Orchestrator: A10 ticked (incl. P-A11 Queue half).
- Next: tester lands W2b (A11–A12) tests + rulings (§9 28–30, ux §13); then builder W2b.
#### architect · 08-A W2b API rulings (spec §9 28–30) · 2026-12-16
- Read: CLAUDE.md, architecture.md, spec-08a.md API §2.7 and §9 rulings 25–27, Test strategy §1 and §5; ux-08a.md §0 item 4, §2 (day picker, states, l.174), UX-AC-A18/A19; plan.md l.243 (A12 retry href); `queue-monitor-states.spec.ts:132`; `audit-log.spec.ts:746–751` (timezone trick).
- Produced: spec-08a.md §9 rulings 28–30 (W2b block). Commit `arch: 08-A W2b API rulings`, local only.
- Decisions: **28** counts href canonical form: D === T (absent, `?day=T`, invalid/out of window) or T null → `/console/queue/counts`; D ≠ T → `/console/queue/counts?day=<D>`; same rule for the retry link and the day picker ("Today" bare). **29** Pago_Pago/Honolulu-then-Kiritimati variant accepted, with conditions (zone chosen once before the first visit; D read from DB and all D-visits asserted on it; T asserted ≠ D, D may be T−1 or T−2; open via `?day=D`; hours from the current timezone/SQL). §5 is the tester's section; the tester amends it. **30** Test strategy §1 describe name stays with the tester (as ruling 25).
- Test changes named: 28 → `ops-pages.test.ts` retry-href cases (no day, `?day=T`, `?day=bogus`, T null → bare; `?day=T−1` → `?day=T−1`) and pw picker "Today" href = `/console/queue/counts`; 29 → fixture keeps conditions (b)–(e); 30 → none.
- State: done (nothing approved)
- Assumptions: [Certain] none of Pago_Pago, Honolulu, Kiritimati observes DST; [Certain] no existing test pins a counts href other than the A10 tab (`/console/queue/counts`); [Likely] the A11 tests are not yet committed, so ruling 28 edits no committed test.
- Next: tester applies 28/29 in the A11/A12 red commit and updates its §1/§5 lines; builder implements the href rule in `counts/page.tsx` and `DayPicker.tsx`.

#### tester · W2b (A11–A12) tests aligned to spec §9 28–30 and UX §13 · 2026-12-16
- Read: CLAUDE.md, architecture.md, spec-08a.md §9 rulings 28–30 and Test strategy §1/§5, ux-08a.md §13 and edited §0/§2b/§2c/§4/§7, UX-AC-A18/A19/A21/A28; the W2b draft c3eb3ae.
- Produced (local `test:` commit on bdaa785, not pushed): `ops-pages.test.ts` — ruling 28 retry hrefs exact (no day, `?day=T`, bogus, T−7, T+1 → bare; T−1 → `?day=T−1`; T null → bare, also with `?day=T−1`); read-failed card keeps tabs, h1, intro and `DayPicker {days, selected}` above the alert, no h2/"Counted at"/"Refresh" (§13 1); no picker on the timezone-unreadable card; new `DayPicker` describe (7 hrefs, "Today" bare, exact names "Today, 16 December 2026" … "Thursday, 10 December 2026", aria-hidden visible text + sr-only name, no aria-label, `aria-current` only on the selected day); `DailyCountsView` "No member visits · 0 refunds · 0 adjustments", "0% of member visits · …", "1 adjustment", hourly Visits = members + guests and Whole day = Visits tile, every "—" cell = aria-hidden "—" + sr-only "no data", no aria-label; new `CentersSection` describe (A12: "Showing 1 active center.", "Showing 3 active centers.", "Showing 1 center.", "Showing all 2 centers, active first.", no role/aria-live, no line when empty; `loadCentersList` mocked, `loadCenters` refused, `NewCenterButton` stubbed). pw: `daily-counts.spec.ts` (tab lands on the bare path; picker hrefs/names/markup exact; "Today" bare on T−1 and on untrusted `?day`; fixture per ruling 29 (b)–(e): D read from `visits.service_day`, every D-visit asserted on it, T ≠ D and D ∈ {T−1, T−2}, the lazy-close visit on T, D link opened via `?day=${D}`); `ops-a11y.spec.ts` ("—" markup, hourly table inside the region, no overflow at 1280 px, overflow + ArrowRight at 800 px); `centers-active.spec.ts` (singular lines, no live region on the result line, focus not moved on first load of either URL, no result line when empty, L: one active throwaway → "Showing 1 active center."); `test-utils/ops.ts` (`pickerName`, `pickerHref`, `visitServiceDays`, credit-backs sub for 0 member visits). Spec Test strategy §1 (two nav describes, ops-pages scope) and §5 (context copy per UX §7, counts fixture per ruling 29) amended.
- Red (local vt): `apps/web` 56 failed / 1022 passed (1078). Reasons: 12 + 12 + 1 grouped "Cannot find package" for `@/app/console/queue/counts/page`, `@/components/console/DailyCountsView`, `@/components/console/DayPicker` (A11, 50 tests); 6 A12 tests fail on the named guard "08 centers result line not built: CentersSection calls loadCenters(), not loadCentersList(showInactive) (plan A12)". typecheck 0, lint 0, `test-pitfalls` 14/14. pw red is CI-only (D-08); CI run id to be recorded after the push.
- testIDs: unchanged from plan A11/A12 (`counts-*`, `centers-result-line`); none new.
- Note for the planner: the `CentersSection` cases sit in `ops-pages.test.ts`, which the plan lists for A10/A11/A13; A12 is added to its steps (the singular "Showing 1 center." cannot be reached in pw on a shared stack).
- State: done locally, not pushed.
- Assumptions: [Likely] `DayPicker` renders with `renderToStaticMarkup` (no async server child); [Likely] the result line is not inside the stubbed `NewCenterButton`; [Certain] no existing assertion was loosened (removed lines are ruling-driven replacements with stricter checks).
- Next: orchestrator pushes → tester records the CI red run (unit + web e2e) → builder A11/A12.
