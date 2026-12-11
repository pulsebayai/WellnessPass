# Maint: nightly-green (repair the hosted-dev nightly)
Branch `maint/nightly-green` (from main 285382c) · Owner approved 11 Dec 2026 (separate maint item beside 06; merges before 06, both touch `.github/workflows/regression.yml`) · Planner design 11 Dec · Status: **approved (owner, 11 Dec 2026, 13:53 IST): every §13 decision as recommended**

## 1. Context and owner decision
- `regression.yml` (nightly, architecture.md release policy 2) has not had a full green run on main since 6 Dec (47598265690, a late scheduled run). Since then **15 of 15** runs on main failed at least one job (§3).
- Owner 9 Dec (roadmap "Nightly"): fixing was deferred until 05 was feature-complete; risk accepted that the nightly cannot flag new hosted regressions meanwhile; **must be green before the R1 release gate**.
- Owner 10 Dec (#87): T7 timing failures tracked as dev noise; fix or formally accept before R1.
- Owner 11 Dec: repair now as maint item `nightly-green`, beside 06, merged before 06.
- This pass: investigation and design only. No code, test or workflow edited.

## 2. Method and what the evidence cannot show
- Source: `gh api …/actions/workflows/regression.yml/runs` (25 newest runs on main, 3–11 Dec), the jobs API for failed steps, and **job logs** (`…/actions/jobs/<id>/logs`, grepped for the Playwright `✘`/numbered failures, Deno `<failure message`, timing `T<n> … FAIL`, Maestro `[Failed]`, `#44 summary`). Issues #33–#94 (`nightly-failure`), #87, #92, #44, #24 and their comments.
- **Cannot show** [Certain]: artifacts (screenshots, `error-context.md`, JUnit files) are not downloadable here; the timing script prints only p95 per gate, not the 30 samples, so the shape of a T7 breach (two stalls vs a general slowdown) is unknown; hosted Supabase function/DB logs are not readable from CI logs, so a hosted 500/`code:"error"` cannot be split into "platform" vs "our SQL"; the Actions cache list (`/actions/caches`) is blocked by this workspace's proxy (403), so cache presence is read from job logs only.
- Correction to the brief: `adb: device offline` / "adb failed with exit code 1" appears **in every Android job, green ones included** (e.g. 149521512734, green, 2 occurrences). It is the emulator runner's boot poll, not a failure. The real failure in 48689007194 is a Maestro assertion (§3 R1).

## 3. Failure table (every failed run on main, 3–11 Dec)
Job: **H** = `regression (dev)` (hosted), **A** = `android e2e` (ephemeral stack). Class: 1 hosted-dev latency/5xx (1a) or dev data growth (1b) · 2 timing gate at the edge · 3 external outage · 4 runner/emulator · 5 real product or test defect. Confidence in brackets.

| # | Run (date UTC, trigger) | Issue | Job | Failing test / gate | Error line (from log) | Class |
|---|---|---|---|---|---|---|
| R1 | 48689007194 (11 Dec 01:18, dispatch, b12d25e) | #94, #93 | H | `console-a11y.spec.ts:37` /console/centers (PA) axe | `page.evaluate: Test timeout of 30000ms exceeded` in `AxeBuilder.analyze` (45.4 s) | 1b [Likely] |
| | | | H | T11 `queue_advance_order` | `db p95 52.326 ms (limit 50 ms) FAIL` | 2 [Likely] |
| | | | A | `staff-cancel-refund` | `Assertion is false: "Start preparing, token 0 0 6", id: queue-action-tea-006 is visible`; hierarchy: card 006 is the last card, its button below the list viewport | 5 test fault [Certain]; fixed on main by 34f0bbe (owner 11 Dec) |
| R2 | 48649719250 (10 Dec 21:17, dispatch) | #92 (closed) | H | `queue-action.test.ts` case; `members-errors.spec.ts:350` UX-AC-11 | body `<title>DNS resolution error \| …supabase.co \| Cloudflare</title>` | 3 [Certain] |
| | | | H | console-a11y centers axe | same 30 s timeout (40.8 s) | 1b [Likely] |
| R3 | 48527137957 (10 Dec 10:38, dispatch) | #86 | H | console-a11y centers axe | 30 s timeout (41.3 s) | 1b [Likely] |
| | | | H | T7 `member_check_in` | `db p95 201.834 ms (limit 50 ms) FAIL` | 2 [Likely] |
| R4 | 48518186712 (10 Dec 09:47, schedule) | #85 | H | console-a11y centers axe | 30 s timeout (39.1 s) | 1b [Likely] |
| R5 | 48514323777 (10 Dec 09:25, dispatch) | #84 | H | console-a11y centers axe | 30 s timeout (39.3 s) | 1b [Likely] |
| | | | H | `console-shell.spec.ts:140` UX-AC-6 (PIN reset → `/login?notice=access_changed`) | `Received string: ".../login"` (no notice) after 15 s | 1a or 5 [Uncertain] |
| | | | H | `console-admin-members` AC-16 ledger.void 5× concurrent | all five `{"ok":false,"code":"error"}` (function's generic 500) | 1a or 5 [Uncertain] |
| | | | H | T7 | `db p95 84.524 ms FAIL` | 2 [Likely] |
| R6 | 48471332193 (10 Dec 04:21, dispatch) | #81 | H | `member-detail.spec.ts:534` UX-AC-16 | `page.goto: Test timeout of 30000ms exceeded` | 1a [Likely] |
| | | | H | T10 `staff_queue` | `db p95 299.001 ms FAIL` | 5 product [Certain]; fixed by #83 (D-56 amended) |
| R7 | 48407502371 (9 Dec 21:17, dispatch) | #77 | H | T7 | `db p95 164.420 ms FAIL` | 2 [Likely] |
| R8 | 48239625562 (9 Dec 05:54, schedule) | #75 | H | `centers.spec.ts:281` UX-AC-21 (inactive detail → reactivate) | `Test timeout of 30000ms exceeded` (30.5 s) | 1b [Likely] |
| R9 | 48163558591 (8 Dec 21:17, dispatch) | #73 | H | console-a11y centers axe | 30 s timeout (32.2 s) | 1b [Likely] |
| R10 | 48008188272 (8 Dec 07:09, schedule) | #67 | H | `members-own.spec.ts:58` UX-AC-33 | `Test timeout of 30000ms exceeded` + `browserContext.close: Protocol error` | 1a [Likely] |
| | | | H | T7 | `db p95 234.631 ms FAIL` | 2 [Likely] |
| R11 | 47921246002 (7 Dec 21:17, dispatch) | #61, #60 | H | `pin-login-pending.test.ts` AC-13 correct temp PIN | status **504**, empty body (gateway) | 1a [Certain: platform 504] |
| | | | A | "Offline sign-in is blocked" | `id: phone-input is visible` false | 4 (#44) [Certain] |
| R12 | 47894705939 (7 Dec 18:47, dispatch) | #59 | A | "Session restore and sign out", "Staff access ended" | `phone-input` not visible (1m 2s each) | 4 (#44) [Certain] |
| R13 | 47737679224 (7 Dec 02:44, dispatch) | #55 | H | `member-checkin` AC-12 rate limit | one call **503** among 30 × 400 | 1a [Certain: platform 503] |
| | | | H | `centers.spec.ts:197` create, `:259` deactivate | new row `E2E Tmp …` not in list (0 rows, 15 s) | 5 product [Certain]: list capped at PostgREST `max_rows` 1000; fixed 7 Dec dee47f0/9d7d4f8 |
| R14 | 47737156518 (7 Dec 02:40, schedule) | #54 | H | (a) drift; `console-admin-members` AC-21 `ledger_history` columns | `SCHEMA DRIFT: … DROP VIEW "public"."ledger_history" … CREATE TABLE "public"."menu_items"`; history listed remote-only `20261206000001/2` | 5 process [Certain]: dev carried 04-A migrations deployed from a branch before main had them |
| | | | H | centers create/deactivate | as R13 | 5 product [Certain], fixed |
| R15 | 47702995735 (6 Dec 21:17, dispatch) | #52 | A | "Session restore and sign out" | `phone-input` not visible | 4 (#44) [Certain] |
| R16 | 47570387860 (5 Dec 21:18, dispatch) | #50, #49 | H | `members.spec.ts:162` UX-AC-3 search | 30 s test timeout (3 searches × reload) | 1a [Likely]; test split approved (#36, PR #51) |
| | | | H | T1 wallet | `db p95 189.733 ms FAIL` | 2 [Likely] |
| | | | A | "Member wallet offline", "Staff with two centers" | `phone-input` not visible | 4 (#44) [Certain] |
| R17 | 47495417676 (5 Dec 07:42, dispatch) | #39 | H | T2 roster | `db p95 60.020 ms FAIL` | 2 [Likely] |
| | | | H | T6 grant HTTP | `p95 2083.2 ms … FAIL` (unpinned region) | 5 test design [Certain]; fixed by D-43 amendment |
| R18 | 47470416587 (5 Dec 02:56, schedule) | #37 | H | `members-errors.spec.ts:438` UX-AC-19 "nothing sent" | watcher counted a Sentry ingest POST | 5 test fault [Certain]; fixed 4921a30/7efc62f |
| R19 | 47318264931 (4 Dec) | #35 | A | "Member signs in" | `phone-input` not visible | 4 (#44) [Certain] |
| R20 | 47202331745 (3 Dec) | #33 | A | "Offline sign-in is blocked" | `"No connection" is visible` false (17 s) | 4 [Uncertain]; pre-#44-diagnostics |

Not failures: 47598265690 (6 Dec, green), 47503190036 / 47476813350 (5 Dec, green), 47470449539 (cancelled).

**New finding from R14 [Certain, from the log]:** the migration-history half of check (a) is broken. It printed `migration history in sync` although two rows were remote-only. The awk strips spaces from the column but the CLI prints an empty column as `` ` ` `` (backticks), so `l==""` is never true. Only the schema diff caught the drift. It is a real check defect (class 5), unfixed.

## 4. Tally
Per failure item (one item = one failing test or gate in one run; R5's two Uncertain items counted under 1a):

| Class | Items | Runs touched | Still occurring on current main? |
|---|---|---|---|
| 1b dev data growth (centers page) | 7 (console-a11y ×6, centers UX-AC-21 ×1) | R1–R5, R8, R9 | **yes**: 6 of the last 7 hosted runs |
| 1a hosted latency / platform 5xx | 7 (page/test timeouts ×3, gateway 504/503 ×2, R5 Uncertain ×2) | R5, R6, R10, R11, R13, R16 | yes, ≈ 1 every 2–3 runs |
| 2 timing gate at the edge | 7 (T7 ×4, T11, T1, T2) | R1, R3, R5, R7, R10, R16, R17 | yes: T7 in 4 of the last 9 runs |
| 3 external outage | 2 (one event) | R2 | no (one-off) |
| 4 runner / emulator (#44) | 6 runs (8 flows) | R11, R12, R15, R16, R19, R20 | **no**: last hit 7 Dec 21:17. 9 nightly Android jobs since 8 Dec all `phone_input=0 crash_anr=0` |
| 5 real defect | 8 (T10, centers > 1000 ×2, dev ahead of main, T6 topology, Sentry watcher, staff-cancel-refund flow, migration-history awk) | R1, R6, R13, R14, R17, R18 | all fixed except **the awk check** (new) and the process cause of R14 (branch deploys to dev) |

Per test (≥ 2 failures): console-a11y /console/centers 6 · T7 4 · centers.spec (create/deactivate/UX-AC-21) 5 items in 3 runs · #44 phone-input 7 flows in 5 runs.
By job (R1–R20): H failed in 16 of 20 runs. A failed in 7 runs: 6 × #44 (all before 8 Dec), 1 × test fault (already fixed).

## 5. Root-cause hypotheses
1. **Dev data growth makes /console/centers slow to scan [Likely].** Centers are never deleted (D-25). Every hosted Playwright run creates throwaway `e2e-tmp-<runId>-<n>` centers and deactivates them in teardown. Evidence: by 7 Dec the list exceeded PostgREST `max_rows` 1000 (R13 product fix dee47f0 "pages past PostgREST max_rows" [Certain]). From 8 Dec, after that fix, the page renders every center, and axe-core's `analyze()` on it times out. Its duration rose from 32.2 s (8 Dec) to 39–45 s (10–11 Dec) against Playwright's 30 s test timeout, so the problem will get worse, not flake away. PR CI (fresh stack, few centers) stays green. Inference: this is "the test is wrong for an ever-growing dev DB", not "the product is slow for a pilot" (R1 has 1–2 centers). But the page has **no paging or filter**, which is a latent product limit for a large network [Likely]. The exact center count on dev is not visible in logs.
2. **Single-sample p95 DB timing gates on shared free-tier compute [Likely].** p95 of 30 is the 29th value, so two slow calls out of 30 fail the gate. T7 and T11 have **no warm-ups** (T1–T5 and T10 have 3). They time `clock_timestamp()` around a write plus `set constraints all immediate`, which includes I/O and lock waits. The breaches (84–235 ms) occur on 04 code as well as 05 code and do not trend with volume (#87). Same-run HTTP gates (T8 0.6–1.1 s against 1.5 s) stay healthy. The samples are not logged, so "two stalls" against "general slowdown" is **[Uncertain]**. T10's 299 ms was a real plan defect (fixed #83), which shows the gate does catch real regressions.
3. **Hosted latency and platform 5xx on free-tier dev [Likely].** Gateway 504/503 with empty or HTML bodies come from the platform, not our function, which always answers JSON [Certain for R11/R13]. Page and test timeouts at 30 s (R6, R10, R16) are consistent with Vercel cold starts plus Mumbai round trips, but logs cannot separate them [Likely]. The R5 pair (`code:"error"` on all 5 concurrent voids; missing `notice=access_changed`) could be either the platform or our code. That needs the Supabase function log of that night, which cannot be read here **[Uncertain]**, so they stay listed as open suspects, not dismissed.
4. **#44 emulator cold start [Certain] — fixed.** The settle/relaunch fix (D-52 amended 9 Dec) holds: 9 consecutive nightly Android jobs since 8 Dec have `phone_input=0 crash_anr=0`, and the relaunch path has never fired.
5. **Process: dev ahead of main [Certain for R14].** `deploy.yml` allows `target: dev` from any ref (`if: inputs.target != 'prod' || github.ref == 'refs/heads/main'`). The 04-A branch was deployed to dev before merge, and main's tests then failed against dev's newer schema. This is expected during hosted proofs but produces misleading red nights.
6. **Two runs per day [Certain].** A 21:17 UTC `workflow_dispatch` from the repo owner account runs every day, and GitHub's own `schedule` arrives 2–12 h late (02:40, 05:54, 07:09, 09:47 UTC). Each failing run opens two issues (H and A). What sends the 21:17 dispatch is not visible here **[Uncertain]**.

## 6. Options per class and recommendation
Rules applied: no existing test is edited, weakened, retried or quarantined without an owner ruling (each such option is an owner decision in §13 with its risk). Prefer waiting for state over racing. Keep the nightly able to catch real hosted regressions. No secrets in logs. CI workflow changes are never batched.

### 6.1 Class 1b — /console/centers on a growing dev DB
| Option | What | Catches real regressions? | Trade-off |
|---|---|---|---|
| A. Per-test timeout for the centers axe test on hosted (e.g. `test.slow()` = 90 s, hosted only) + annotate the row count it scanned | Test edit (owner) | Yes, the a11y verdict is unchanged | Buys time only. Growth is linear, so it breaks again at roughly 3× today's rows; the annotation makes that visible early |
| B. Product: the centers list shows active centers by default with an "Include inactive (n)" toggle, or pages at 50 | Designer + builder; UX change; `centers.spec` UX-AC-21 and the a11y test read inactive rows, so tests change too | Yes, and it fixes the latent scale limit | Scope beyond a maint item. Fits 08 ops-config (center config) |
| C. Scope axe to the first N rows (`exclude` the rest) | Test edit | Partly: rows beyond N are unscanned (identical markup) | Weakens coverage; not recommended |
| D. Quarantine the test on hosted only (`@hosted-skip`) | Test edit | No for this page on hosted (PR CI still runs it locally) | Hides the signal; not recommended |
| E. Additive: a nightly "dev growth" report step (service key, counts only: centers active/inactive, `e2e-tmp-*`, memberships at E2E Center) | Workflow + script | n/a (report, not a gate) | Makes growth measurable; no test change |

**Recommendation:** E now (no ruling needed), plus **A** (owner ruling, decision 3). Return **B** to the orchestrator as a roadmap proposal for 08, so A becomes temporary.

### 6.2 Class 1a — hosted latency and platform 5xx
| Option | What | Risk |
|---|---|---|
| A. Extend the existing #57 helper (`supabase/tests/functions/test-utils/gateway.ts`: `restartOnGateway`, `MAX_GATEWAY_RESTARTS = 2`) to every hosted Deno case. A case restarts only when the response is **platform-originated** (5xx with an empty or non-JSON body, or Cloudflare HTML; `isFunctionErrorBody` = our JSON never restarts), at most 2 restarts, and each restart is logged `gateway-restart <status> <case>` | Owner ruling (decision 5); test edit across files. A platform outage that lasts the whole case still fails. Our own 500 (`{"ok":false,"code":"error"}`) never restarts, so R5's void failure would still be red |
| B. Hosted-only Playwright test timeout 30 → 60 s (`timeout: local ? 30_000 : 60_000` in `playwright.config.ts`); `expect` stays 15 s; local and PR CI unchanged | Owner ruling (decision 4). A page that takes 30–60 s on hosted passes. Mitigation: the HTTP gates T1–T5 (reported), T6/T8/T12 (1.5 s) and T14 (1 s) still measure API latency, and the Playwright JSON keeps per-test durations |
| C. Playwright `retries: 1` on hosted | Retry into green; contradicts D-52 spirit and "never retry to pass". **Not recommended** |
| D. Accept: the 20-run window shows 1a in ≈ 1 of 3 runs, which alone blocks "N consecutive green" | n/a |

**Recommendation:** A + B. Also, for R5's two Uncertain items: if they recur after A/B, the next failing night's Supabase function log (dashboard, owner) decides whether it is our defect. Recorded under Risks, not dismissed.

### 6.3 Class 2 — DB timing gates on free-tier dev
"The gate is wrong for a free-tier dev DB" differs from "the product is slow". Prod is Pro with dedicated compute, and no timing runs there (data writes are forbidden on prod; T7/T11 roll back but still run as owner). Staging is also free tier. So the gate's job on dev is to catch **plan and regression changes** (as T10 did), not to certify absolute latency.
| Option | What | Effect on real-regression detection | Ruling? |
|---|---|---|---|
| A. Print the distribution per DB gate: `T<n> samples: min / median / p95 / max ms, k of 30 over limit` (numbers only) | none (additive) | Shows whether a breach is 2 stalls or a shift | **No ruling** (no verdict change) |
| B. Confirm on breach: if a DB gate's p95 > limit, re-measure that gate once (a fresh 30 calls); FAIL only if the second p95 also > limit; both p95s printed; a `::warning` names the first breach | A real plan regression (T10's 299 ms) breaches both and still fails; a 2-stall batch is excused once | **Owner** (gate semantics, decision 6) |
| C. Add 3 warm-ups to T7 and T11 (as T1–T5, T10) | Loses cold-path signal for the first call (cold path still covered by T8 HTTP) | Owner |
| D. Gate on median instead of p95 | Hides tail regressions | Owner; not recommended |
| E. Raise the limit (e.g. 100 ms) | Weakens; a 2× regression slips | Owner; not recommended |

**Recommendation:** A (now) + B. C only if A shows the breaches are the first calls of a batch. HTTP gates (T6, T8, T12, T14) unchanged; none breached after the D-43 fix.

### 6.4 Class 3 — external outage
No product change. Recommendation: the tracking-issue comment (§8) recognises Cloudflare/DNS HTML bodies in the failure text and tags the night `external outage (evidence: <line>)`. Such a night is **not** counted as green and **does not reset** the green streak unless the owner says so (decision 1). The owner can rule on it, and no auto-pass applies.

### 6.5 Class 4 — emulator
Nothing to fix now. #44 is quiet for 9 nightly runs (8 Dec – 11 Dec). D-52 lets the owner promote the crash gate after ≥ 5 clean runs. That is now possible, but it is **out of scope here** (it changes `android-e2e-run.sh` exit semantics, a separate maint item). It is listed as decision 11 for the owner's information. #24 (port 54324) has not recurred in this window. Its mitigation (ephemeral port range + one restart) is in `android-e2e.yml`.

### 6.6 Class 5 — open defects
- **Migration-history check (new, unfixed):** move the inline awk into `scripts/ci/migration-history-check.sh` (builder) that treats `` ` ` `` / empty / whitespace-only cells as missing. Tested with fixture tables copied from R14's log shape (tester). This strengthens a check, so no weakening ruling is needed, but it is a CI workflow change (single, never batched).
- **Dev ahead of main (process):** options: (a) keep branch deploys to dev (needed for hosted proofs) and make the nightly name the cause. When the remote history has versions that main lacks, the drift step fails first with `DEV AHEAD OF MAIN: <versions>` and the tracking comment says so; the night does not count as green. (b) Forbid branch deploys to dev (proofs then need staging). **Recommend (a)** (decision 8).

## 7. Definition of "green" for the R1 gate (proposal, decision 1)
**5 consecutive canonical nightly runs on main** (one per calendar day, the canonical trigger of decision 9) in which **both** jobs (`regression (dev)` and `android e2e`, full flow set, not SUBSET) conclude `success` on the first attempt. No "re-run failed jobs" counts. A night with a class-3 external outage, proven by a log line, is neither green nor a reset if the owner rules so in the tracking issue. A confirmed-on-breach timing pass (§6.3 B) counts as green but is listed in the streak record. The streak and its run ids go into the R1 release record (`sdlc/releases/R1.md`) as evidence.
Why 5: it matches the D-52 acceptance rule (5 consecutive runs). With today's ≈ 1-in-3 1a rate, the 1a fixes are needed before 5 is reachable.

## 8. Issue handling (proposal, decision 2)
- Replace "one new `nightly-failure` issue per failing job per run" with **one rolling tracking issue per job**: `Nightly regression (dev) — tracking` and `Nightly android e2e — tracking` (label `nightly-failure`). New script `scripts/ci/nightly-issue.ts` (builder), called by the two notify steps:
  - finds the open tracking issue by exact title and label (creates it if none). It **comments** on failure with: date, run link, SHA, and the failing test/gate names read from `test-results/junit-*.xml` / `web-e2e.json` / timing lines. It prints names and verdict lines only, never bodies, env or PIN (`FIXTURE_PIN` value and `+91` phone patterns are masked before posting, as `android-e2e-diag.ts` masks digit runs).
  - Known signatures get a tag in the comment (`#87 T7`, `external outage`, `#44`). Tags are matched on fixed strings only, never used to pass a run.
  - On a **green** canonical run it comments `green (<streak>/5)`. It never closes the issue itself; the owner or orchestrator closes it when §7 is met.
- The 20 open per-night issues (#33 … #94) are closed by the orchestrator with one comment each linking the tracking issue and this doc's §3 row, **after the owner agrees**. #87 and #44 stay open as cause issues until their decisions land.

## 9. Constraints from existing tests (no contract change needed if kept)
- `scripts/tests/regression-wiring.test.sh` cases 1–8, 11, 15 assert `regression.yml`'s DEV_DB_URL wiring, the volume seed/timing steps, timing.txt in the evidence, and the hosted Deno list; cases 12 and after 12 assert the `android` job's `uses: ./.github/workflows/android-e2e.yml` and that the hosted suite has no cron step and no `supabase start`. **No existing case reads the notify steps or the drift step** [Certain, grep]. So §10 changes leave them green without edits. New cases are added, never edited.
- `scripts/tests/volume-timing.test.sh` is a test path (tester-owned). Its `--self-test` cases pin `p95`, the verdict at 50.0/50.1 and the limits. §6.3 A/B add new cases and must keep every existing one unchanged.
- `android-e2e.yml` is **not changed** (APK cache contract, `android-e2e-speed.md` §3).

## 10. Steps
CI workflow change: one tester → builder → verifier loop, never batched (D-44). Proof runs: `gh workflow run regression.yml --ref maint/nightly-green -f target=dev` (hosted dev, branch code; writes only throwaway test data as the nightly does).
- [ ] **T0 owner** rules §13 decisions 1–10. Each test edit below exists only if its decision says yes.
- [ ] **T1 tester (red).**
  - (a) New `scripts/tests/migration-history-check.test.sh`: fixture tables `scripts/tests/__fixtures__/migration-history/{in-sync,remote-only,local-only,empty-cells}.txt` copied in shape from R14 (backtick cells). Expects exit 0 / 1 / 1 / 1 and the `DEV AHEAD OF MAIN: 20261206000001 20261206000002` line for remote-only (if decision 8 = a). Red: script missing.
  - (b) New `scripts/tests/nightly-issue.test.ts` (node:test) against a fake `gh` on PATH that records calls. Cases: creates the tracking issue when none is open; comments (never creates) when one is open; the comment lists failing names from fixture JUnit/JSON/timing text; masks a planted `FIXTURE_PIN` value and `+91 90000 0xxxx`; tags fixed signatures; green run → `green (n/5)` with n read from the previous comments; never calls close. Red: script missing.
  - (c) `regression-wiring.test.sh` **new** cases 17+: the drift step calls `bash scripts/ci/migration-history-check.sh` and swallows nothing; both notify steps call `node scripts/ci/nightly-issue.ts` with `GH_TOKEN` only (no service key, no `FIXTURE_PIN` in their env); no notify step uses `gh api …/issues -f title=` directly any more; a `dev growth report` step exists, `if: always() && env.TARGET == 'dev'`, gets the service key and calls `scripts/assert-dev-ref.sh` before any curl. Red: steps missing.
  - (d) `volume-timing.test.sh` **new** self-test cases: distribution line format; confirm-on-breach verdicts (first ≤ limit → PASS without re-measure; first > and second ≤ → PASS + warning; both > → FAIL) if decision 6 = B. Existing cases untouched. Red: functions missing.
  - (e) Only if decisions 3/4/5 say yes, the owner-ruled test edits: `console-a11y.spec.ts` centers case hosted `test.slow()` + row-count annotation; `playwright.config.ts` hosted timeout; `gateway.ts` + the hosted Deno cases wrapped in `restartOnGateway`. These are relaxations with no red. Proof = §12 P3, and the verifier checks each edit against the ruling's exact text.
  - Run `bash scripts/tests/run.sh fast` locally. Commit `test: maint nightly-green — migration history, tracking issue, wiring, timing distribution (red)`. Push and read the `ci` **unit** job. The handoff records the run id, failing test names and a one-line reason each.
- [ ] **T2 builder.** `scripts/ci/migration-history-check.sh`, `scripts/ci/nightly-issue.ts`, `scripts/ci/dev-growth-report.sh` (calls `assert-dev-ref.sh "$SUPABASE_URL"` first; `Prefer: count=exact` HEAD requests; prints counts only), and the `regression.yml` edits: the drift step uses the script; a new `dev growth report` step after `Web e2e`; both notify steps → `nightly-issue.ts`; `notify-android` gets `actions/checkout` + node for the script. No change to the Deno list, the timing steps' wiring, the `android` job or `android-e2e.yml`. Unit job green, then full `ci` green, then the proof runs (§12). Commit `build: maint nightly-green — migration-history check, tracking issue, dev growth report`.
- [ ] **T3 verifier.** Red run reason (`gh run view <id> --log-failed`), green `ci`, diff ⊆ §11, no existing test case edited except the ruled ones (diff of each against its ruling), no `${{ }}` inside new `run:` lines, no secret or PIN in the proof-run logs (grep the job log for the fixture PIN pattern and `+91`), and the tracking-issue comment on the branch proof run (posted to a **test issue**, see §12 P2) carries names only.
- [ ] **T4 reviewer + PR.** Review. After owner confirmation, the release-policy item 2 sentence (decision 10) is added as a separate `arch:` commit. PR with the §12 proof table. Merge **before 06** (owner). After merge, the orchestrator closes the old issues (§8, with owner OK) and starts the §7 streak count.

## 11. Files that change
- New (builder): `scripts/ci/migration-history-check.sh`, `scripts/ci/nightly-issue.ts`, `scripts/ci/dev-growth-report.sh`
- Changed (builder): `.github/workflows/regression.yml`: drift step (a), new `dev growth report` step, notify steps in `suite` and `notify-android`
- New (tester): `scripts/tests/migration-history-check.test.sh`, `scripts/tests/nightly-issue.test.ts`, `scripts/tests/__fixtures__/migration-history/**`, `scripts/tests/__fixtures__/nightly-issue/**`
- Changed (tester, new cases only): `scripts/tests/regression-wiring.test.sh`, `scripts/tests/volume-timing.test.sh` (plus the distribution and confirm logic it owns)
- Changed (tester, only if ruled): `apps/web/e2e/console-a11y.spec.ts`, `apps/web/playwright.config.ts`, `supabase/tests/functions/test-utils/gateway.ts` and the hosted Deno test files that adopt it (`pin-login.test.ts`, `pin-login-pending.test.ts`, `pin-change.test.ts`, `console-admin.test.ts`, `console-admin-members.test.ts`, `member-checkin.test.ts`, `queue-action.test.ts`, `auth-settings.test.ts`)
- After owner confirmation: `sdlc/product/architecture.md` (release policy item 2 sentence only; architecture lock is 06's, as for android-e2e-speed)
- Docs: `sdlc/maint/nightly-green.md`
- Not changed: `.github/workflows/android-e2e.yml`, `ci.yml`, `deploy.yml`, `scripts/ci/android-e2e-*`, any product code, any migration.
- **Overlap with 06:** 06 will add a `tv_board` anon timing gate (most likely a new block in `scripts/tests/volume-timing.test.sh` and its wiring in `regression.yml`) and a Vercel-protection check step in `regression.yml`. Both files are in this list, so 06 rebases onto this branch after merge. To keep the rebase small, this item (i) does not reorder or rename existing `regression.yml` steps, (ii) adds its `volume-timing.test.sh` helpers as new functions next to `p95`/`verdict`, so 06's new gate can call the confirm-on-breach helper, and (iii) adds no step between `(b) Query timing on seeded volume` and `(b) Query timing (staging/prod)`.

## 12. Proof of done
| # | Run | Must show |
|---|---|---|
| P1 | `ci` on the last commit | full green; unit log shows the new tests passing and `regression-wiring` cases 1–16 unchanged and passing |
| P2 | `regression.yml` dispatch on the branch, `-f target=dev` | drift step prints `migration history in sync` via the script (or `DEV AHEAD OF MAIN` if dev is ahead, which is then the expected red); `dev growth report` prints counts only; timing lines show the distribution; the notify step, pointed at a **test issue title** (`Nightly … — tracking (maint test)`, env override used only in this proof), posts a names-only comment. The test issue is closed after the proof |
| P3 | Same dispatch (or a second one), if decisions 3–5 are yes | the ruled tests pass on hosted; any `gateway-restart` lines are listed in the PR |
| P4 | After merge: the §7 streak | 5 canonical green nightlies recorded in the tracking issue (owner closes it) |

## 13. Owner decisions needed
1. **Definition of green:** (a) 5 consecutive canonical nightlies, both jobs, first attempt, no re-runs (outage nights neither count nor reset if you rule so); (b) 3 consecutive; (c) 7 of 7 days. **Recommend (a).**
2. **Issue handling:** (a) one rolling tracking issue per job, a comment per failure, the orchestrator closes #33–#94 as duplicates now; (b) keep one issue per night. **Recommend (a).**
3. **/console/centers axe on growing dev:** (a) hosted-only `test.slow()` on that one test + row-count annotation, plus a roadmap proposal to 08 for an "active by default / include inactive" or paged centers list; (b) the product change now in this item (designer + spec; out of maint scope); (c) quarantine on hosted. **Recommend (a).** Risk: temporary; it buys roughly 3× growth headroom.
4. **Hosted Playwright test timeout 30 → 60 s (hosted only; expects stay 15 s):** yes / no. **Recommend yes.** Risk: a page taking 30–60 s on hosted passes; API latency stays gated by T6/T8/T12/T14.
5. **Gateway-5xx restart for all hosted Deno cases** (platform-originated responses only, max 2, logged; our JSON errors never restart): yes / no. **Recommend yes.** Risk: a short platform blip is excused; a sustained outage still fails.
6. **DB timing gates (T1–T5, T7, T10, T11):** (a) distribution logging only; (b) (a) + confirm-on-breach (re-measure once, fail if both breach); (c) (b) + warm-ups for T7/T11; (d) median gate; (e) raise the limit. **Recommend (b)**, which also closes #87 as "fixed by confirm-on-breach" once 5 green nights pass. Risk: a gate that breaches half the time is excused on those nights; any consistent regression still fails.
7. **Migration-history check fix:** approve the stricter check (it may turn nights red that were silently "in sync"). **Recommend yes.**
8. **Dev ahead of main:** (a) keep branch deploys to dev; the nightly fails first with a named `DEV AHEAD OF MAIN` cause and that night does not count; (b) forbid branch deploys to dev. **Recommend (a).**
9. **Canonical nightly trigger:** a 21:17 UTC `workflow_dispatch` from the repo owner account runs daily, and GitHub's `schedule` fires 2–12 h late, so there are two runs per day. (a) Keep the dispatch as canonical (please confirm its source) and remove the `schedule:` trigger; (b) keep `schedule` only; (c) keep both and count only the first completed run per day. **Recommend (c)** until you confirm the dispatch source, then (a).
10. **architecture.md release policy item 2** (06 holds the lock): replace "a failure opens a `nightly-failure` issue" with "a failure comments on the job's rolling `nightly-failure` tracking issue" plus, if 6(b), "DB timing gates re-measure once on a breach and fail only if both p95s breach". Minimal edit, separate `arch:` commit. **Recommend yes.**
11. (Information, not in this item) #44 crash gate: 9 consecutive clean nightly Android runs (`phone_input=0 crash_anr=0`) meet the D-52 "≥ 5" bar. Promoting it is a separate maint item if you want it.

**Owner ruling (11 Dec 2026, 13:53 IST): "nightly repair I will [go] with your recommendation".** Decisions 1–10 are approved as recommended above, including the three that change existing test behaviour: (3) hosted-only `test.slow()` + row-count annotation on the `/console/centers` axe test, with a roadmap proposal to 08; (4) hosted-only Playwright test timeout 30 → 60 s, assertions stay 15 s; (6) timing gates log the distribution and re-measure once on a breach, failing only if both breach; no limit raised, no median gate. The ruling covers exactly the test changes named in this document; any other change to an existing test needs a new ruling. Decision 11 (#44 crash gate) is information only. The 21:17 UTC dispatch sender is still unknown (decision 9 applies: count the first completed run per day).

## 14. Separate item (noted, not designed here)
`deploy.yml` runs "Mobile JS update (EAS Update)" (step at line 110) **after** "Web (Vercel)" (line 71) in the same job. A Vercel failure (e.g. the daily deployment limit) therefore skips the phone update, although the two are independent. It is already listed as its own maint item (roadmap, owner 11 Dec). Not touched here; `deploy.yml` is out of this item's files.

## 15. E2E APK cache: will tonight's nightly seed main's cache?
- **Order and conditions [Certain, android-e2e.yml]:** `Save E2E APK` is step 20, **before** `Run Maestro on emulator` (step 25). Its `if:` is `steps.fp.outputs.cacheable == 'true' && steps.apk.outputs.cache-hit != 'true' && steps.build.outcome == 'success' && steps.verify.outcome == 'success'`, with the implicit `success()` of all earlier steps and `continue-on-error: true`. A later Maestro, emulator or `adb` failure **does not prevent the save**. Any earlier failure does prevent it: `supabase start`, seed, `pnpm install`, fingerprint, NDK install, Gradle build, or verify.
- **Evidence [Certain]:** nightly 48689007194 (b12d25e) logged `Cache not found … wp-e2e-apk-v1-774ff831…`, `E2E APK: built and stored (wp-e2e-apk-v1-774ff831…)`, `Cache saved with key: wp-e2e-apk-v1-774ff831…`, and only then Maestro failed. `Save Android NDK` was skipped because the NDK cache already hit on main (`Cache hit for: android-ndk-27.1.12297006-Linux-X64`).
- **Tonight [Likely]:** main has changed fingerprint inputs since b12d25e (72319af, `apps/mobile` safe-area inset; 34f0bbe touched only `.maestro`, which is excluded). So tonight is a miss, the APK is built (~21 min), then verified and saved under a new key in the `refs/heads/main` scope. That holds if the build succeeds and no setup step before it fails.
- **Reuse by feature branches [Likely]:** branch runs may restore caches from the default branch, but only on an **exact** key match. The branch must have identical app inputs (`apps/mobile` minus tests and flows, `packages/`, lockfile, root config, `android-e2e.yml`, the fingerprint script), identical build env (incl. the local anon key, stable so far), and the same Node/Java versions and runner image. Caveats: `setup-node` `22` and Temurin `17` float, so a new Node 22.x or Java 17.x release between the nightly and the PR run changes the key and forces a rebuild (fail-safe, only slower). Any edit to `android-e2e.yml` changes the key too. Unused entries are evicted after 7 days (10 GB LRU). 06 (web + SQL, no `apps/mobile` change) should hit if it is rebased onto the main commit the nightly built. The cache list itself is not readable from this workspace (proxy 403), so a hit is confirmed only by a branch run's `E2E APK: cache hit` line.
- Side note: `android-e2e.yml` uses `concurrency: android-e2e-${{ github.ref }}, cancel-in-progress: true`. A manual `android-e2e` dispatch on main while the nightly's Android job is still building would cancel it before the save. The two daily `regression` runs do not collide (`regression-dev` group, no cancel).

## 16. Risks
- R1 Excused real regressions: confirm-on-breach (6b) and hosted timeouts (4) can excuse an intermittent real slowdown. Mitigated by printed distributions, the `::warning` on first breach, and the tracking issue listing every excused night.
- R2 R5 suspects (`code:"error"` on concurrent voids; missing `access_changed` notice) may be product defects. If either recurs after T2, the owner pulls that night's Supabase function log, and the planner opens a defect item. They are not closed by this item.
- R3 Growth continues (1b): §6.1 A is temporary; without the 08 proposal the axe test breaks again.
- R4 Tracking-issue script receives `GH_TOKEN` only; it must never get the service key or `FIXTURE_PIN` (wiring case in T1 c).
- R5 Rebase friction with 06 on `regression.yml` / `volume-timing.test.sh`; mitigated by §11 rules and merge order.

## Session log
### 2026-12-11 · planner
- **Read:** CLAUDE.md, architecture.md (release policy 1–2, D-08, D-43, D-52), roadmap.md (Nightly 9 Dec, 06 start 11 Dec, R1 gate list), `sdlc/maint/android-e2e-speed.md`, `.github/workflows/regression.yml`, `android-e2e.yml`, `deploy.yml` (step order only), `scripts/tests/regression-wiring.test.sh` (header + cases 15–16), `scripts/tests/volume-timing.test.sh` (header, p95/verdict), `apps/web/playwright.config.ts`, `apps/web/e2e/console-a11y.spec.ts`, `apps/web/lib/centers-query.ts`, `supabase/tests/functions/test-utils/gateway.ts` (exports). Via `gh` REST: 25 `regression` runs on main (3–11 Dec), the jobs of 20 failed runs, 23 job logs (grepped), issues #24, #33–#94 (`nightly-failure`), #87, #92, comments on #50, #61, #92.
- **Produced:** this design doc (commit in the handoff).
- **State:** design draft. No code, test or workflow edited. Waiting on owner decisions §13.
- **Assumptions:**
  - [Certain] `adb: device offline` is present in green Android jobs and is not a failure cause.
  - [Certain] The migration-history awk misses backtick-empty cells (R14 log).
  - [Certain] #44 has not hit in 9 nightly Android jobs since 8 Dec.
  - [Certain] The APK save precedes Maestro and does not depend on it (48689007194).
  - [Likely] The console-a11y timeouts come from center-list growth (the count on dev is not visible).
  - [Likely] The T7/T11/T1/T2 breaches are free-tier stalls (samples not logged).
  - [Likely] Tonight's nightly misses the APK cache and saves a new key.
  - [Uncertain] The R5 pair is a platform issue rather than our code.
  - [Uncertain] The source of the daily 21:17 dispatch.
- **Next:** the orchestrator takes §13 to the owner. The 08 roadmap proposal (centers list default filter or paging) goes to the orchestrator. After the rulings, tester T1.

### 2026-12-11 · tester · T1 (red)
- **Read:** CLAUDE.md, architecture.md (release policy 1–2, Test paths, D-43, D-44, D-52), `.claude/agents/sdlc-tester.md`, this doc in full (§13 owner ruling 13:53 IST); `regression.yml`, `scripts/tests/{run.sh,regression-wiring.test.sh,volume-timing.test.sh,regression-summary.test.ts,android-e2e-apk.test.ts}`, `scripts/assert-dev-ref.sh`, `supabase/tests/functions/test-utils/gateway.ts` and the 8 hosted Deno files (registration forms, burst cases), `apps/web/playwright.config.ts`, `apps/web/e2e/console-a11y.spec.ts`; R14 job log 146359768357 (`migration list` table shape).
- **Produced:** **27e005a** `test: maint nightly-green — migration history, tracking issue, wiring, timing distribution (red)`; draft PR **#98** (REST; no push-triggered run on a PR-less branch; no `mobile-e2e` label).
  - (a) new `scripts/tests/migration-history-check.test.sh` + `__fixtures__/migration-history/{in-sync,remote-only,local-only,empty-cells}.txt` (R14 shape, backtick cells; plain-shape empty/whitespace cells).
  - (b) new `scripts/tests/nightly-issue.test.ts` (16 node:test cases) + `__fixtures__/nightly-issue/` (`bin/gh` REST stub, `results-failure/` with `functions.junit.xml` copied to `junit-functions.xml` at run time so `regression-summary.test.ts`'s recursive fixture scan is unaffected, `results-empty/`).
  - (c) `regression-wiring.test.sh` new cases **22–25** (17–21 were taken by 05 A19b; 1–21 untouched, 132 → 133 ok locally on the old workflow: case 24's "no gh issue create" is green on arrival).
  - (d) `volume-timing.test.sh` new function `nightly_green_self_test` (called at the end of `self_test`; existing cases untouched, +90/−0).
  - (e) ruled relaxations (decisions 3, 4, 5), each hosted-only: `console-a11y.spec.ts` centers case `test.slow(hosted, …)` + annotation `centers rows scanned` + one log line, `hosted` = the config's `local` condition negated (`WP_BASE_URL` not `http://localhost…`), no assertion touched; `playwright.config.ts` `timeout: local ? 30_000 : 60_000` (30 s = Playwright's default, so local/PR is unchanged; `expect` 5 s / 15 s unchanged); `gateway.ts` new `HOSTED` (only `https://<20-char ref>.supabase.co`), `isPlatformResponse`, `gatewayTest` (= `Deno.test` itself when not hosted; no fetch observation when not hosted), 8 hosted files register their cases with `gatewayTest` (bodies unchanged); the 3 burst cases with their own `restartOnGateway` stay on `Deno.test` (`console-admin` 121st call, local-only) or the new `wtestOwnRestart` (member-checkin AC-12, queue-action AC-7), so no case gets more than 2 restarts.
- **Red run:** `ci` **48748274919** on 27e005a. `unit` (job 149857378720) failed for the expected reasons only (node: 132 tests, 116 pass, 16 fail):
  - `migration-history-check.test.sh`: 20 cases FAIL "script missing: scripts/ci/migration-history-check.sh" (in-sync/remote-only/local-only/empty-cells/mismatch/fail-closed); the old-awk documentation case passes.
  - `nightly-issue.test.ts`: all 16 cases fail "nightly-issue script missing: scripts/ci/nightly-issue.ts".
  - `regression-wiring.test.sh` 22: "no step runs bash scripts/ci/migration-history-check.sh test-results/migrations.txt"; 23: "suite job: no step runs node scripts/ci/nightly-issue.ts", "notify-android job: no step runs node scripts/ci/nightly-issue.ts"; 24: "regression.yml has no gh api …/issues … -f title= line" (the two old notify lines); 25: "no step runs bash scripts/ci/dev-growth-report.sh", "scripts/ci/dev-growth-report.sh missing".
  - `volume-timing.test.sh` self-test: 21 cases FAIL with `rc=127` / empty output (`distribution`, `confirm_on_breach`: command not found); the limits-unchanged case passes.
  - Knock-on, same reason: `scripts volume (2/2)` (job 149857378704) existing case `volume-timing.test.sh: no args -> --self-test … (0 psql, 0 curl calls)` fails "want exit 0, got 1" because the self-test now holds the red cases above. It turns green with the helpers; no test edit.
  - Green in the same run: lint, typecheck, build, db, **functions** (all 8 edited Deno files on the local stack, 0 `gateway-restart` lines: the PR path is unchanged), **web e2e** (edited config + spec locally), `scripts volume (1/2)`.
- **Hooks for the builder (T2), exact contracts (details in each test file's header):**
  - `bash scripts/ci/migration-history-check.sh <file>`: data row = a line with `|` whose Local or Remote cell, stripped of spaces/tabs/backticks, is a 14-digit version (a cell stripping to "" is missing). All rows equal → stdout `migration history in sync`, exit 0. Remote-only → stdout `DEV AHEAD OF MAIN: <v> <v>…` (file order, single spaces), exit 1. Local-only or mismatched → a line starting `MIGRATION HISTORY DRIFT` naming the version(s), exit 1 (no DEV AHEAD line unless a remote-only row exists). No arg / missing file / no data row → exit 2, never "in sync".
  - `node scripts/ci/nightly-issue.ts --job <regression|android> --result <success|failure|cancelled|skipped> [--results <dir, default test-results>]`; env `GITHUB_REPOSITORY`, `GITHUB_SERVER_URL`, `GITHUB_RUN_ID`, `GITHUB_SHA`, `GITHUB_REF` (required; missing → exit 2), `WP_DATE` (default today UTC), `NIGHTLY_ISSUE_TITLE` (P2 proof override), `GH_TOKEN` for gh only. GitHub via `gh api` REST only, JSON parsed in the script (stub rejects `--jq`/`--template` and other subcommands). Titles `Nightly regression (dev) — tracking` / `Nightly android e2e — tracking`; find = open, label `nightly-failure`, exact title, not a PR; else create once (label `nightly-failure`) and comment on the new number. Exactly one comment per run; first line `nightly <date> green (<n>/5)` | `nightly <date> failure…` | `nightly <date> not counted…` (a script line for that date already exists); n = 1 + k of the latest counted `green (k/5)` script comment, else 1 (human and not-counted comments skipped). Body: run link, SHA (≥ 7 chars), failing names only (JUnit `<failure>/<error>` names with entities decoded, Playwright JSON `status: unexpected` file + title, timing ` FAIL` lines, drift.txt lines). Masks: `FIXTURE_PIN` value literally if set; `+91` phones; bare 10-digit 6–9 numbers not inside longer digit runs; standalone 6-digit runs; 11-digit run ids and 14-digit versions stay readable. Tags: `#87 T7` on a `T7 … FAIL` line; `external outage` when a failure text contains `DNS resolution error` (text never posted). `--result skipped` → exit 0, no gh call; ref ≠ `refs/heads/main` without the override → exit 0, no gh call. Usage errors → exit 2 before any gh call; gh failure → exit 1. Never PATCH/PUT/DELETE, never `state=closed`.
  - `scripts/ci/dev-growth-report.sh` (env `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`): first non-comment `assert-dev-ref.sh` line before the first `curl` line; a refused target (look-alike host, other ref, `https://example.com`, empty) → non-zero exit, no curl, key never printed.
  - `regression.yml` (cases 22–25): drift step keeps `supabase migration list --remote … | tee test-results/migrations.txt`, then `bash scripts/ci/migration-history-check.sh test-results/migrations.txt` writing to `test-results/drift.txt` (a pipe needs `PIPESTATUS[0]` on the line or `set -o pipefail` in the step; no `${{ }}`), then the unchanged `db diff` half. Suite notify step: `if:` with `always()` and `TARGET == 'dev'`, `GH_TOKEN: ${{ github.token }}`, line `node scripts/ci/nightly-issue.ts --job regression --result "$…"` (value via env, no `${{ }}` on the line), no service key / FIXTURE_PIN / DEV_DB_URL / `secrets.` in the step. `notify-android`: `needs: android`, job `if:` with `always()`, `actions/checkout` and `actions/setup-node` (`node-version: 22`) before one step `node scripts/ci/nightly-issue.ts --job android --result "$…"` with `GH_TOKEN: ${{ github.token }}` and no secret anywhere in the job. No `gh api …/issues … -f title=` and no `gh issue create` left. One step named "dev growth report", `if: always() && env.TARGET == 'dev'`, `SUPABASE_SERVICE_ROLE_KEY: ${{ … }}`, running `bash scripts/ci/dev-growth-report.sh` (no `${{ }}` on that line), after the Web e2e step and not between the two "(b) Query timing" steps.
  - No testIDs needed.
- **Not the builder's (test path):** `volume-timing.test.sh` `distribution <gate> <limit>` and `confirm_on_breach <gate> <limit> <measure_fn>` (formats in the file header of `nightly_green_self_test`) and their use in `--full` for T1–T5, T7, T10, T11. The builder never edits test paths, so per the 04 D-6 / 05 A19 precedent a **separate tester session** writes them after the builder (author ≠ checker); that also turns `scripts volume (2/2)` green.
- **State:** T1 red recorded; T2 not started. Box T1 not ticked (verifier ticks after T3).
- **Assumptions:**
  - [Certain] Every new failure in 48748274919 is a missing script, step or function (read from the `unit` and `scripts volume (2/2)` logs), not a syntax or setup error.
  - [Certain] The PR path is unchanged by (e): `gatewayTest === Deno.test` and no fetch patch unless `SUPABASE_URL` matches `https://<20 chars>.supabase.co`; the Playwright timeout is 30 s locally either way; `test.slow(false)` is a no-op; functions and web e2e were green in the red run.
  - [Likely] Decision 3 + 4 together make the hosted centers axe limit 3 × 60 s = 180 s (the design's "90 s" assumed the 30 s base). If the owner wants 90 s, that is `test.setTimeout(90_000)` instead and needs a ruling.
  - [Likely] Notify on dev only (`TARGET == 'dev'`) and post nothing off main unless the title override is set: the tracking titles are dev's and §7 counts only main nightlies. A staging/prod dispatch therefore no longer opens an issue; flag for the verifier/owner if that is not wanted.
  - [Likely] The hosted restart uses any 500–599 with a non-function body (design §6.2 A: empty, non-JSON or Cloudflare HTML), wider than the burst set `GATEWAY_STATUSES`; the burst cases keep their own rule unchanged.
  - [Uncertain] Whole-case restarts on hosted cost extra pin-login/IP budget; a restarted case that is not re-runnable fails again (fail closed, never a false pass). P3 will show.
- **Next:** builder T2 (scripts + `regression.yml` per the hooks above), then the tester (script) session for the two `volume-timing.test.sh` helpers and their `--full` use, then verifier T3.

### 2026-12-11 · builder · T2
- **Read:** CLAUDE.md, architecture.md (release policy 1–2, Test paths, D-31/D-32, D-44), `.claude/agents/sdlc-builder.md`, this doc (§6, §8, §10 T2, §11, §13 ruling, tester T1 handoff); the contracts in `scripts/tests/migration-history-check.test.sh`, `scripts/tests/nightly-issue.test.ts` (+ `__fixtures__/nightly-issue/bin/gh` and result fixtures), `scripts/tests/regression-wiring.test.sh` cases 22–25 and helpers; `regression.yml`, `scripts/assert-dev-ref.sh`, `scripts/regression-summary.ts`, `apps/web/playwright.config.ts` (reporters), `centers`/`center_memberships` columns.
- **Produced:** (SHA in the commit below)
  - New `scripts/ci/migration-history-check.sh` (awk; cells stripped of spaces/tabs/backticks/CR; exit 0 in sync, 1 `DEV AHEAD OF MAIN:` / `MIGRATION HISTORY DRIFT …`, 2 no arg/file/data row).
  - New `scripts/ci/nightly-issue.ts` (Node built-ins only; `gh api` REST with `--input -`, paged GETs; exact title + label + open + not a PR, lowest number wins; one comment per run; first line `green (n/5)` / `failure (<result>)` / `not counted (…)`; names only, deduplicated, in a ```` ```text ```` block so test titles cannot @-mention or render markdown; `junit-web-e2e.xml` skipped when `web-e2e.json` exists (same tests); masks PIN literal over the whole body, phones and standalone 6-digit runs on name lines).
  - New `scripts/ci/dev-growth-report.sh` (`assert-dev-ref.sh "$SUPABASE_URL"` first; key to curl via `-K -` config on stdin, never argv; HEAD + `Prefer: count=exact`; prints centers total/active/inactive, `e2e-tmp-*` (active), memberships at `e2e-center`; a failed request prints `unavailable`, exit 0; refused target exit 3, missing key exit 2).
  - `regression.yml`: drift step's awk → `bash scripts/ci/migration-history-check.sh test-results/migrations.txt | tee -a test-results/drift.txt; test "${PIPESTATUS[0]}" -eq 0` (db diff half unchanged); new step `dev growth report (counts only)` right after Web e2e (`if: always() && env.TARGET == 'dev'`, dev-gated service key, tees `test-results/dev-growth.txt`); suite notify → `Nightly tracking issue` (`if: always() && env.TARGET == 'dev'`, env `GH_TOKEN`, `JOB_RESULT: job.status`, `NIGHTLY_ISSUE_TITLE: inputs.issue_title`); `notify-android` → `if: always() && needs.android.result != 'skipped'`, checkout + setup-node 22 + one step with `GH_TOKEN` and `ANDROID_RESULT: needs.android.result`. No `${{ }}` on any new `run:` line. Deno list, timing steps, `android` job, android-e2e.yml, ci.yml, deploy.yml untouched.
- **Local:** `bash scripts/tests/run.sh fast` → every `*.test.sh` green except `volume-timing.test.sh` (only the 21 `nightly_green_self_test` cases: `distribution`/`confirm_on_breach` not defined, expected); node 132/132 pass (incl. nightly-issue 16/16); migration-history-check all pass; regression-wiring 1–25 all pass. `pnpm lint` 0, `pnpm typecheck` 0; `nightly-issue.ts` also clean under `tsc --strict --noUncheckedIndexedAccess`.
- **Deviations from plan:**
  - B-1 New optional `workflow_dispatch` input `issue_title` (regression.yml `on:`), passed only to the suite notify step as `NIGHTLY_ISSUE_TITLE`. Reason: §12 P2 needs the notify step of a branch run to post to a test issue, and the script only posts off main when that env var is set; a per-dispatch input is the narrowest way (a repo variable would also redirect main nightlies until unset). Empty on schedule runs, so main nightlies are unchanged. The android notify gets no override (P2 names only the regression notify).
  - B-2 `notify-android` job `if:` adds `&& needs.android.result != 'skipped'` (saves a runner on staging/prod dispatches; the script would exit 0 on `skipped` anyway).
  - B-3 (from the tester's T1 assumption, kept) the suite notify posts only on `TARGET == 'dev'`: a staging/prod dispatch no longer opens an issue.
- **State:** T2 implemented; box not ticked (verifier ticks after T3). Expected red in CI until the tester's helper session: `unit` (`volume-timing.test.sh` self-test, 21 cases) and `scripts volume (2/2)` (`no args -> --self-test`). CI run id in the orchestrator report.
- **Assumptions:**
  - [Certain] `test "${PIPESTATUS[0]}" -eq 0` after `… | tee` fails the step under Actions' `bash -e` (no pipefail) when the check exits 1 or 2, so `db diff` is not reached on history drift (as before).
  - [Likely] PostgREST answers a HEAD with `Prefer: count=exact` with `Content-Range: */N` (or `0-x/N`); the script takes the part after `/`. P2 shows the real output.
  - [Likely] `job.status` in the suite notify step's env is `success`/`failure`/`cancelled` for the steps before it.
  - [Uncertain] Whether the owner wants staging/prod dispatch failures tracked somewhere (B-3).
- **Next:** tester (separate session) writes `distribution` / `confirm_on_breach` in `volume-timing.test.sh` and their `--full` use; then full green `ci`; then verifier T3 and the §12 proof runs (P2 dispatch: `-f target=dev -f issue_title='Nightly regression (dev) — tracking (maint test)'`).

### 2026-12-11 · owner ruling (14:38 IST, "approve all" to the orchestrator's list)
- **Centers axe on hosted:** a fixed **90 s** limit (`test.setTimeout(90_000)`, hosted only) instead of `test.slow()`. `test.slow()` combined with the hosted 60 s test timeout (decision 4) gave 3 × 60 = 180 s. Local/PR runs are unchanged (default 30 s); no assertion changes.
- **B-3 accepted:** staging and prod dispatches no longer open or comment on an issue (the notify step runs on `TARGET == 'dev'` only). No test change.

### 2026-12-11 · tester · helpers (separate session; author ≠ checker, 04 D-6 / 05 A19)
- **Read:** CLAUDE.md, architecture.md (release policy 1–2, Test paths), `.claude/agents/sdlc-tester.md`, this doc (§6.3, §10, §11, §13 ruling, T1 tester handoff, T2 builder handoff), `scripts/tests/volume-timing.test.sh` in full (incl. the `nightly_green_self_test` header contract), `scripts/tests/seed-volume-guard.test.ts` (runTiming stubs and every timing.txt assertion), `scripts/tests/__fixtures__/psql-stub/psql`, `scripts/ci/nightly-issue.ts` (timing ` FAIL` parsing), `regression.yml` timing/evidence steps, `apps/web/e2e/console-a11y.spec.ts`.
- **Produced:** **0d63361** `test: maint nightly-green — timing distribution + confirm-on-breach helpers; centers axe fixed 90 s on hosted (owner 11 Dec 14:38)`.
  - `volume-timing.test.sh`: new pure helpers next to `p95`/`verdict`: `distribution <gate> <limit>` and `confirm_on_breach <gate> <limit> <measure_fn>` (+ `cob_last`/`cob_details`), formats exactly as the T1 self-test header pins. `--full` wiring for T1–T5, T7, T10 and T11 only: each gate's body became a `*_measure <attempt>` function (prints the distribution line, then its p95; a failed measurement writes its existing FAIL text via `measure_fail`), run by a new `db_gate` through `confirm_on_breach`. Distribution, `::warning::` and confirm lines go to stdout (job log) and the new `test-results/timing-samples.txt`, **never to timing.txt**, because `seed-volume-guard.test.ts` requires exactly one `T7 `/`T10 `/`T11 ` line there. timing.txt keeps one gate line in the existing format `<gate> <label>: db p95 <p> ms (limit <L> ms) PASS|FAIL`. Only after a first breach does it read `db p95 <p1> ms, re-measured <p2> ms (limit <L> ms) PASS|FAIL`, so it still ends in ` PASS`/` FAIL` for `nightly-issue.ts` and the `#87 T7` tag. A psql error still stops the run with exit 1 (sentinel `$TMP/psql.failed`, as before). No SQL, limit, run count, warm-up or HTTP gate (T6/T8/T12/T14) changed; none of the 21 T1 cases and no existing self-test case was edited.
  - `console-a11y.spec.ts` centers case: `test.slow(hosted, …)` → `if (hosted) test.setTimeout(90_000);` (owner 14:38). The comment is updated, the row-count annotation and the log line are kept, no assertion changed.
- **Local:** `bash scripts/tests/run.sh fast` exit 0; volume-timing self-test all pass (21 nightly-green cases included); `node --test` of the 23 volume-timing cases in `seed-volume-guard.test.ts` 23/23 with no edits; `pnpm lint` 0, `pnpm typecheck` 0.
- **Green run:** `ci` **48755699032** on 0d63361, conclusion success: what changed ✓, lint ✓, typecheck ✓, build ✓, unit ✓ (149882529777; log shows the distribution/confirm cases `ok`), scripts volume (1/2) ✓, scripts volume (2/2) ✓ (the T1 knock-on `no args -> --self-test` is green), db ✓, functions ✓, web e2e ✓, evidence summary ✓. `android-e2e` 48755699030 skipped (no `mobile-e2e` label, D-07).
- **State:** T1 + T2 + helpers are complete and CI is fully green. Boxes are not ticked (the verifier ticks after T3).
- **Assumptions:**
  - [Certain] The stub tests cannot exercise "first breach, second pass" because the psql stub returns the same output on every call. That path is pinned only by the self-test (`cob '52.326 40.1'`) and will first show on hosted dev (P2 or a nightly) as a `::warning::` plus the `re-measured … PASS` gate line.
  - [Certain] A re-measure re-runs the same rolled-back SQL (T7/T10/T11 roll back, T1–T5 read only), so nothing is kept. A breach night costs up to one extra batch per breaching gate.
  - [Likely] `timing-samples.txt` ends up in the `regression-evidence-dev` artifact because the upload step takes all of `test-results/`. P2 confirms this.
  - [Uncertain] The verifier or owner may want the distribution in timing.txt as well. That would need an owner-approved change to the existing `linesOf(…).length === 1` cases, so I did not do it.
- **Next:** verifier T3: red run 48748274919 (T1) and the T2 builder run, green run 48755699032, diff ⊆ §11, the ruled edits (decisions 3 as amended 14:38, 4, 5) against their ruling text, and **builder deviation B-1** (`issue_title` workflow_dispatch input feeding `NIGHTLY_ISSUE_TITLE`) to accept or reject (B-2 noted; B-3 accepted by the owner at 14:38). Then the orchestrator runs the §12 proof dispatches (P2/P3: `gh workflow run regression.yml --ref maint/nightly-green -f target=dev -f issue_title='Nightly regression (dev) — tracking (maint test)'`).

### 2026-12-11 · tester · review-fix round (reviewer T4 I-1..I-5, N-1, N-2; red)
- **Read:** CLAUDE.md, architecture.md (release policy 1–2, Test paths), this doc (§6.2 A, §7, §8, §13 ruling and the 14:38 ruling, every session-log entry), `scripts/ci/nightly-issue.ts`, `scripts/ci/migration-history-check.sh`, `scripts/tests/{nightly-issue.test.ts,migration-history-check.test.sh,regression-wiring.test.sh,run.sh}`, `__fixtures__/nightly-issue/**`, `regression.yml` (suite env, notify steps, hosted Deno list), `supabase/tests/functions/{test-utils/gateway.ts,gateway-utils.test.ts}`, repo greps for `WORKER_LIMIT`/`BOOT_ERROR`/`WORKER_ERROR`. The reviewer's findings came from the orchestrator's brief (the full review text is not in the repo).
- **Produced:** **c086271** `test: maint nightly-green — review fixes: bot-only streak, override guard, excused block, name cap + retry, gateway platform-5xx narrowed (red)`. Pushed after the hosted proof run 48756899482 completed (10:50 UTC).
  - `nightly-issue.test.ts`: header contract items 11–15 and 17 new cases (17–33). `bin/gh` stub: optional `fail-plan.json` (per method + route regex, `times`; fails like real gh: error JSON on stdout, `gh: <msg> (HTTP <s>)` on stderr, exit 1; kinds `5xx` 502, `503`, `secondary` 403 "…secondary rate limit…", `422`), failed attempts logged with `failed: <kind>`; comments are returned unchanged, so they can carry `user`.
  - `migration-history-check.test.sh`: one new block (N-2, 3 checks). `regression-wiring.test.sh`: new case 26 (N-1).
  - `gateway.ts` (I-3, my file, stricter): `isPlatformResponse(status, text)` now classifies the raw body text: 5xx and (empty/whitespace, or not JSON incl. HTML, or exactly a `RUNTIME_LIMIT_ANSWERS` entry); every other JSON → false. New exports `RUNTIME_LIMIT_ANSWERS` (546 `WORKER_LIMIT`, 503 `BOOT_ERROR`), `isRuntimeLimitAnswer`. The observer passes the text. `gatewayTest === Deno.test` off hosted is unchanged. `WORKER_ERROR` 500 was left out on purpose because it means our function crashed. Self-checks: 10 new `Deno.test` cases appended to `supabase/tests/functions/gateway-utils.test.ts`. That is where the existing #57 self-checks live, and the ci `functions` job runs it (`deno test … supabase/tests/functions`). It is not in the hosted Deno list.
- **Fixture edits to existing cases (I-1; no assertion changed):** the base env of `run()` gains `NIGHTLY_ISSUE_RETRY_DELAY_MS: '0'` for every case. Each change below only adds `user` to a comment:
  1. Case "green run → green (n/5) …": `nightly 2026-12-08 failure`, `nightly 2026-12-09 green (1/5)`, `nightly 2026-12-09 not counted …` and `nightly 2026-12-10 green (2/5)` get `user: BOT`. The `Owner: looked at this, fine.` comment gets `user: HUMAN`.
  2. Case "green after a failure, and green on a fresh issue …": `nightly 2026-12-09 green (4/5)` and `nightly 2026-12-10 failure` get `user: BOT`.
  3. Case "a second run on the same date is 'not counted' …": `nightly 2026-12-10 green (2/5)` and `nightly ${DATE} green (3/5)` get `user: BOT`.
  `BOT` = `{login:'github-actions[bot]', type:'Bot'}`. `HUMAN` = `{login:'example-owner', type:'User'}`. The `Comment`/`User`/`FailPlan` types and the `failed?` field on `Call` are additive. All 16 original cases pass on the current script.
- **Local:** `bash scripts/tests/run.sh fast` gives only the expected reds: node 149 tests, 137 pass, 12 fail (all new nightly-issue cases); `migration-history-check.test.sh` N-2 ×3; `regression-wiring.test.sh` case 26; every other `*.test.sh` green. `pnpm lint` 0, `pnpm typecheck` 0. The gateway self-checks were run under Deno 2.9.9 with a local node:assert shim, because jsr is blocked here: 25/25 pass. `deno check` of gateway.ts is clean.
- **Red run:** `ci` **48767586915** on c086271.
  - `unit` (job 149923228537) failed for the expected reasons only:
    - nightly-issue (I-1) "a non-bot 'green (4/5)' comment is ignored …": got `green (5/5)`, want `green (3/5)` (non-bot comments counted).
    - (I-1) "a non-bot 'failure' comment after a bot green does not reset the streak": got `green (1/5)`, want `(3/5)`.
    - (I-1) "a non-bot comment for today … does not make the run 'not counted'": got `not counted`.
    - (I-2) "override equal to a canonical title → exit 2 …": exit 0, posted to #77.
    - (I-2) "override without the ' (maint test)' suffix → exit 2": exit 0, issue created.
    - (I-4) "green run with a 're-measured … PASS' gate …": no `Excused (confirm-on-breach):` block.
    - (I-4) "a failure run lists excused gates too …": no Excused block.
    - (I-5) "120 failing names → first 50, then '… and 70 more'": 120 names listed.
    - (I-5) "very long names keep the body under 30 000 characters …": body 123 159 chars.
    - (I-5) "a 5xx on the first gh call is retried once …": exit 1 on the first 502, no retry.
    - (I-5) "a secondary rate limit (HTTP 403) or a 503 on the comment POST is retried once": exit 1, no retry.
    - (I-5) "a gh failure that remains after the one retry → exit 1 (two attempts, no third)": 1 attempt, want 2.
    - `migration-history-check.test.sh` N-2 header-only / empty / error: exit 2, but stdout has no `MIGRATION HISTORY DRIFT (no rows in CLI output)` line (the script writes the no-rows message to stderr only).
    - `regression-wiring.test.sh` 26 "suite notify step env: VERCEL_AUTOMATION_BYPASS_SECRET: ''": the line is missing.
  - Five new cases are green on arrival and guard existing behaviour: bot comment today → not counted; valid override and empty override; green without a re-measured gate → no block; exactly 50 names → no "… and" line; 422 not retried.
  - `functions` (job 149923228670) is green: the 10 new gateway self-checks pass in CI, along with the existing 15 and every Deno file on the local stack.
- **Contracts for the builder** (`scripts/ci/nightly-issue.ts`, `scripts/ci/migration-history-check.sh`, `regression.yml`; details in each test file's header):
  - I-1: a script comment is one with `user.login === 'github-actions[bot]' && user.type === 'Bot'`. Only those feed the streak and the "already today" check. Any other author is ignored whatever its first line, including a look-alike login, `type: 'User'` with the bot login, and a missing `user`.
  - I-2: `NIGHTLY_ISSUE_TITLE` non-empty must end with ` (maint test)` and must not equal either canonical title; otherwise exit 2 before any gh call, on any ref and for either job. An empty value counts as unset.
  - I-4: on every result, `timing.txt` lines from `--results` that contain `re-measured` and end with ` PASS` are masked like names and posted as these lines: `Excused (confirm-on-breach):`, then "```text", then the lines, then "```". With none, the word `Excused` does not appear. The first line is unchanged (`green (n/5)` on green). A `re-measured … FAIL` line stays in the failing list.
  - I-5 cap: the Failing fence holds at most the first 50 names in collection order, then a final line exactly `… and <N> more` (U+2026; N = names not listed) inside the same fence. The comment body is < 30 000 chars; with long names, list fewer than 50 and keep N exact. With ≤ 50 names there is no `… and` line.
  - I-5 retry: a failed gh call is retried exactly once when stderr matches `/HTTP 5\d\d/` or contains `secondary rate limit` (any case). The wait before the retry is `NIGHTLY_ISSUE_RETRY_DELAY_MS` ms (tests set 0; the default is yours). Any other failure is not retried. A failure that remains → exit 1. The retry resends the same body.
  - N-2: on no data row (header only, empty, error text), print `MIGRATION HISTORY DRIFT (no rows in CLI output)` to **stdout** and still exit 2. Missing file and no argument are unchanged.
  - N-1: the suite notify step's `env:` gains `VERCEL_AUTOMATION_BYPASS_SECRET: ''` (or `""`). Every case 22–25 rule still applies (no `secrets.` in the step).
- **Known limitation (I-3 second point, for the owner; not redesigned):** in `gatewayTest` on hosted, once an attempt has seen one platform response, *any* failure of that attempt restarts the case. An intermittent product race that fails in the same attempt as a platform blip is therefore excused, up to 2 restarts, each logged `gateway-restart …`. The narrowed classifier only shrinks the set of responses that open that window. It is also recorded in a comment above `withPlatformRestart`.
- **Assumptions:**
  - [Certain] Every new red in 48767586915 is missing behaviour, not a syntax or setup error. The 16 original nightly-issue cases and wiring cases 1–25 pass unchanged.
  - [Likely] Runtime limit-answer shapes come from the repo only: the #57 comment in `gateway.ts` for local CLI 3.4.0 and the `pin-change-network.test.ts` 546 fixture. `pin-login.test.ts:351` says a hosted 546 "is not JSON", and that case is covered by the non-JSON rule. If hosted ever sends a different JSON for these, it will fail instead of restarting, which is fail-closed.
  - [Likely] Real `gh api` prints `gh: <message> (HTTP <status>)` on stderr for HTTP errors, which is what the retry rule keys on. The existing `fail-post` stub line `gh-stub: HTTP 502` also matches `/HTTP 5\d\d/`, so that case now takes 2 attempts and still exits 1.
  - [Uncertain] Retrying a POST after a 5xx can, in principle, post a duplicate comment if GitHub had accepted the first one. The reviewer asked for a retry on every call, and I kept that.
- **No testIDs needed.**
- **Next:** builder fixes I-1, I-2, I-4, I-5, N-1 and N-2 in `scripts/ci/*` and `regression.yml` against the contracts above. Then a full green `ci`, then verifier (red run 48767586915 + the fixture-edit list above).

### 2026-12-11 · builder · review-fix round
- **Read:** the tester's review-fix handoff above ("Contracts for the builder"), `scripts/tests/nightly-issue.test.ts` header items 11–15 and cases 17–33, the `bin/gh` fail-plan, the `migration-history-check.test.sh` N-2 block, `regression-wiring.test.sh` case 26.
- **Produced:** **ef4e372** `build: maint nightly-green — review fixes: bot-only streak, override guard, excused block, name cap + retry, drift line, bypass secret blanked`. Only these files changed: `scripts/ci/nightly-issue.ts`, `scripts/ci/migration-history-check.sh`, `.github/workflows/regression.yml`.
  - **I-1:** a comment counts for the streak or for "already today" only if `user.login === 'github-actions[bot]' && user.type === 'Bot'`.
  - **I-2:** a non-empty `NIGHTLY_ISSUE_TITLE` must end with ` (maint test)` and must not equal a canonical title; otherwise exit 2 before any gh call. A new `NIGHTLY_ISSUE_RETRY_DELAY_MS` is validated as an integer from 0 to 120000 ms (default 5000); otherwise exit 2.
  - **I-4:** on every result, `timing.txt` lines that contain `re-measured` and end with ` PASS` go into an `Excused (confirm-on-breach):` block, masked like names.
  - **I-5:** the Failing list holds at most 50 names, then `… and <N> more`. The body budget is 29 000 characters, leaving margin under 30 000 for PIN masking. Each listed line is clipped to 2 000 characters as a safety net. A gh call is retried once when stderr matches `/HTTP 5\d\d/` or `secondary rate limit` (any case), after the delay.
  - **N-2:** when the CLI output has no data row, the script prints `MIGRATION HISTORY DRIFT (no rows in CLI output)` to stdout and still exits 2.
  - **N-1:** the suite notify step's env gains `VERCEL_AUTOMATION_BYPASS_SECRET: ''`.
- **Duplicate-comment risk:** before resending a comment POST that failed transiently, the script re-reads the issue's comments with paged GETs. It does not resend if a bot comment already has the same first line and the same run link. The tests count only POSTs: the retry cases still show exactly 2 POST attempts, because the fake gh never stores a failed POST. If that re-read fails, the script resends, because a possible duplicate is better than a lost night. A local check against the stub (POST 502 once, matching bot comment present) showed 1 POST and "stored after all; not resent". What remains is a narrow window where GitHub stores the comment after the re-read; the result would be one duplicate comment, which the streak logic tolerates (it would read as "not counted").
- **Deviations:** the 2 000-character clip per listed line and the validation of the retry-delay variable. The contracts say nothing about either; both only tighten behaviour.
- **Local:** `bash scripts/tests/run.sh fast` is green: all `*.test.sh` pass, node 149/149. `pnpm lint` 0, `pnpm typecheck` 0, and `tsc --strict` on `nightly-issue.ts` is clean.
- **CI:** run **48769878682** on ef4e372 is **all green**: what changed, lint, typecheck, unit, build, db, functions, web e2e, scripts volume 1/2 and 2/2, evidence summary.
- **State:** review fixes are done. No box ticked.
- **Assumptions:**
  - [Likely] real `gh api` prints `(HTTP 5xx)` on stderr, as the tester's stub models.
  - [Likely] a comment that GitHub stored is visible to an immediate re-read after the retry delay.
- **Next:** verifier (red run 48767586915 plus the green run 48769878682).
