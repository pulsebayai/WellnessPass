# Maint: t6-confirm (T6 grant gate re-measures once on a breach)
Branch `maint/t6-confirm` (from main fe5a0fc) · Owner decision (a), 12 Dec 2026 (roadmap "Maint t6-confirm") · Architecture lock lent from 07 for the D-62 amendment only · Architect design 12 Dec · Status: **approved** (owner, 12 Dec 2026 11:27 IST: "let us do T6 fix", recommendations accepted)

## 1. Problem and evidence
- T6 = 20 × `console-admin` `ledger.grant` from the runner, pinned `x-region: ap-south-1`, p95 ≤ 1500 ms (D-43 amended). Under D-62 it is the only gate in `volume-timing.test.sh --full` that writes and is HTTP **and** has no re-measure, so one platform blip turns the night red.
- Nightlies 11 and 12 Dec failed on T6 alone: p95 1627 / 1522 ms (latest run 48926790675). Range over 14 runs 903–1843 ms. Not caused by 06 (owner, roadmap 12 Dec). This workspace has a shallow clone, so the `console-admin` history was not re-checked here. The regression job's streak stays at 0 until this merges.

## 2. Design (as the DB gates, D-62; limit, pin and call count unchanged)
All code lives in `scripts/tests/volume-timing.test.sh` (a test path).
- `grant_time` becomes a gate wrapper (like `db_gate`) around `confirm_on_breach T6 "$GRANT_P95_LIMIT_MS" grant_measure`. Its output goes to stdout and `$SAMPLES_OUT`. `timing.txt` keeps **exactly one** T6 line.
- `grant_measure <attempt>`: 20 calls exactly as today (fresh `idempotencyKey` per call, `credits:1`, membership = member 1999 `+91 90000 21998` from `counts`, probe admin token, `x-region: ap-south-1`). Order IDs: attempt 1 `VOL-T6-<runId>-<n>` (unchanged), attempt 2 `VOL-T6-<runId>-r<n>`, n = 1…20. The prefix keeps them unique per center (`subscriptions_order_live`), and the length stays ≤ 26 of 64. Each reply must be 200 + `ok:true` with `x-sb-edge-region` = ap-south-1. Otherwise `measure_fail T6 <line>` and exit 1. The function never calls `say`, because it runs in a subshell. Samples go to `$TMP/T6.samples.<attempt>`. It then prints `distribution T6 1500`, and the p95 last.
- A failed call in batch 1 fails T6 at once with no re-measure. A failed call in batch 2 fails T6. There are never more than 2 batches (40 calls).
- **Writes:** batch 1 writes 20 grants of 1 credit, as today. An excused night writes 20 more of 1 credit to the same membership. That is ≤ 40 ledger + subscription + audit rows per night, all on dev, volume member 1999 only. It is no fixture wallet (`+91 90000 0xxxx`), and no other gate reads that membership. The per-entry cap is 1–100 and T6 grants 1. There is no balance cap, and a grant cannot lower a balance. `console-admin` allows 120 calls / 60 s per actor, so 40 calls fit.
- **Line formats** (p95 printed `%.1f` as today):
  - stdout/samples, per batch: `T6 samples: min <a> / median <b> / p95 <c> / max <d> ms, <k> of 20 over limit`. A breach adds `::warning::T6 p95 <p1> ms over limit 1500 ms; re-measured once: p95 <p2> ms` and the `T6 confirm-on-breach: …` verdict (the existing helper formats).
  - timing.txt, no breach (unchanged): `T6 console-admin ledger.grant: p95 <p> ms over 20 calls (limit 1500 ms; region ap-south-1 on all) PASS`
  - timing.txt, re-measured: `T6 console-admin ledger.grant: p95 <p1> ms, re-measured <p2> ms over 20 calls each (limit 1500 ms; region ap-south-1 on all) PASS|FAIL`
  - timing.txt, failed call: batch 1 unchanged (`… FAIL (call <n>: HTTP …)` / `… FAIL (call <n>: region <r>, want ap-south-1; x-sb-edge-region not pinned)`); batch 2 `… FAIL (re-measure call <n>: region <r>, want ap-south-1; x-sb-edge-region not pinned)` (n = 1…20 within the batch; the HTTP variant likewise).
- **Parser:** `scripts/ci/nightly-issue.ts` lists a timing.txt line containing `re-measured` and ending ` PASS` under Excused, and names lines ending ` FAIL`. **No parser change.** A pre-existing gap, not changed here: failed-call lines end in `)`, so they are not named in the tracking comment (the same holds for DB-gate `measure_fail` lines).

## 3. Files that change
`scripts/tests/volume-timing.test.sh` (above, plus the header lines 5, 5j and the `nightly_green_self_test` header saying T6 is confirm-on-breach) · `scripts/tests/seed-volume-guard.test.ts` (new cases, `consoleTimeNth` stub option) · `scripts/tests/__fixtures__/curl-stub/curl` (opt-in `CURL_STUB_T6_LOG`: `console-admin body=<body>` per call, body only, never a header or token) · optional `scripts/tests/nightly-issue.test.ts` (one case: a re-measured T6 PASS line appears under Excused) · `sdlc/product/architecture.md` (done in this commit) · this file. No source, `scripts/ci`, workflow or migration change.

## 4. Steps (single loop, never batched: the script receives `DEV_DB_URL`)
Every file is a test path, so **there is no builder step**. As with nightly-green (04 D-6 / 05 A19 precedent), author ≠ checker is kept by two tester sessions.
- [ ] **S1 tester A (red).** New cases in `seed-volume-guard.test.ts`, existing cases unedited: (i) calls 1–20 = 18 × 0.300 s + 2 × 1.501 s, calls 21–40 = 0.300 s → exit 0, 40 console-admin calls, one T6 timing line `p95 1501.0 ms, re-measured 300.0 ms … PASS`, `::warning::T6` in stdout, two `T6 samples:` lines in timing-samples.txt and none in timing.txt; (ii) both batches with 2 × 1.501 s → exit 1, the T6 line has both p95s and ends ` FAIL`, `RESULT: FAIL`, 40 calls; (iii) all fast → 20 calls, no `re-measured`, no T6 warning, one `T6 samples:` line, the PASS line byte-identical to today; (iv) batch 1 breach, call 23 header `us-east-2` → exit 1, 23 calls, the line contains `re-measure call 3:` and `region us-east-2,`; (v) batch-1 region or HTTP failure → no re-measure (call count = failing call). Plus the body log: 40 distinct keys and order IDs, attempt 2 order IDs `VOL-T6-<runId>-r1…r20`, `credits:1`, the same membershipId. Push, confirm red in `scripts volume` (both shards; each new test runs in exactly one shard), and record the run id + reasons. Commit `test:`.
- [ ] **S2 tester B (implementation, separate session).** §2 in `volume-timing.test.sh` only. `scripts volume` and the unit job go green, then a full green `ci`. Commit `test:`.
- [ ] **S3 verifier.** Red run failed for the stated reasons. Green full run. Diff ⊆ §3. No existing case edited or weakened. Limits/pin/`GRANT_RUNS` unchanged. No secret or phone in any new output.
- [ ] **S4 proof.** `gh workflow run regression.yml --ref maint/t6-confirm -f target=dev`. timing.txt has one T6 line and timing-samples.txt a `T6 samples:` line. A hosted breach cannot be forced; the breach paths are proven by S1/S2. Then owner merge, before 07 touches the timing script.

## 5. Risks
- R1 A re-measure can hide an intermittent `console-admin` slowdown (accepted by the owner, D-62 amended). A consistent regression still fails both batches. The excused line stays visible in the tracking comment.
- R2 Up to 20 extra dev rows on an excused night (§2). This is bounded, volume-only and reported by nothing else. Dev growth stays tracked by `dev growth report`.
- R3 If tester B reused batch-1 order IDs, batch 2 would fail with a conflict, not a timing error. Case S1 (body log) pins the IDs.
- R4 The night's runtime grows by ≤ 20 calls (~30 s) only on a breach.

## Owner decisions (12 Dec 2026, 11:27 IST)
1. Accepted: an excused night writes up to 20 extra 1-credit grants on dev volume member 1999 (≤ 40 per night).
2. The existing gap (single-call failure lines not ending in ` FAIL`, so the tracking comment does not name them) is out of scope; separate follow-up issue.

## Session log
#### orchestrator · gate · 2026-12-12
- Produced: design approved; next tester A (red tests).
#### tester A · step 1 · 2026-12-12
- Read: CLAUDE.md, this file (§2–§4), architecture.md D-62 (amended), `scripts/tests/volume-timing.test.sh` (`grant_time`, `confirm_on_breach`, `db_gate`, `distribution`), `scripts/tests/seed-volume-guard.test.ts`, `scripts/tests/__fixtures__/curl-stub/curl`, `scripts/tests/run.sh` (VOLUME_SHARD_RE), `scripts/ci/nightly-issue.ts` l.170–180.
- Produced (commit dc59be9, `test:`): `seed-volume-guard.test.ts`: additive `Stubs.consoleTime` / `consoleTimeNth` / `consoleBodyNth`, `TimingRun.t6Log`, `CURL_STUB_T6_LOG` passed on every run; 6 new cases at the end of the file (names avoid `T1[0-4]`/c-word → all in shard 2); no existing case edited. `curl-stub/curl`: opt-in `CURL_STUB_T6_LOG` → `console-admin body=<body>` per console-admin call (body only; existing logs and counts unchanged). `volume-timing.test.sh` untouched (S2 is tester B's).
- State: red confirmed. Local: whole file 42 tests, 37 pass, 5 fail (the 5 new red ones); lint, typecheck, test-pitfalls green. **CI run 48940177198** (head dc59be9): `scripts volume (1/2)` success; `scripts volume (2/2)` failure, 36 tests, 31 pass, 5 fail:
  - `T6 confirm-on-breach: breach then pass → exit 0, 40 calls, …` — "want 40 console-admin calls (20 + one re-measure batch of 20), got 20" (no re-measure yet).
  - `T6 confirm-on-breach: breach in both batches → exit 1, 40 calls, …` — "want 40 console-admin calls, got 20" (no re-measure yet).
  - `T6 confirm-on-breach: no breach → 20 calls, no re-measure, PASS line byte-identical …` — "timing-samples.txt: want one T6 distribution line, got 0" (T6 prints no `T6 samples:` line yet; 20 calls and the PASS line already hold).
  - `T6 confirm-on-breach: a failed call in the re-measure batch → …` — "want 23 console-admin calls (stop at the failed call), got 20" (no batch 2 yet).
  - `T6 confirm-on-breach: stub body log → 40 distinct idempotency keys and order IDs …` — "want 40 console-admin bodies (20 + a re-measure batch of 20), got 20" (no batch 2 yet).
  - Green on arrival (guard, by design (v)): `T6 confirm-on-breach: a failed call in batch 1 → FAIL at that call, never re-measured (guard)` — the current single-shot code already stops at the failed call; it pins that S2 keeps it so (also with a slow batch 1).
- Assumptions: [Certain] exact timing.txt lines asserted as in §2 (`p95 1501.0 ms, re-measured 300.0 ms over 20 calls each (limit 1500 ms; region ap-south-1 on all) PASS`, `… FAIL (re-measure call 3: region us-east-2, want ap-south-1; x-sb-edge-region not pinned)`, `… FAIL (re-measure call 5: HTTP 200 code internal)`); the no-breach line stays byte-identical (`p95 10.0 ms` and `p95 1500.0 ms` at the limit). [Certain] distribution lines asserted with exact min/p95/max and `k of 20 over limit`, median as `[0-9.]+` (awk may print `300` or `300.0`); the confirm verdicts use the existing `confirm_on_breach` formats with limit 1500. [Likely] the breach-then-pass case also requires the T6 distribution lines on stdout (design: "stdout/samples, per batch"). [Uncertain] none.
- Testability IDs: none (no UI).
- Next: tester B — S2 in `volume-timing.test.sh` only (`grant_time` → confirm-on-breach wrapper + `grant_measure`, header lines); make `scripts volume` both shards green and then a full green `ci`; no change to the test file or the stub.
#### tester B · step S2 · 2026-12-12
- Read: CLAUDE.md, this file (§2–§4 + tester A's handoff), `scripts/tests/volume-timing.test.sh` (`grant_time`, call site, `confirm_on_breach`, `db_gate`, `measure_fail`, `distribution`), the 6 new T6 cases at the end of `scripts/tests/seed-volume-guard.test.ts`.
- Produced (commit a086fb3, `test:`): `scripts/tests/volume-timing.test.sh` only. `grant_time` is now a gate wrapper (as `db_gate`) around `confirm_on_breach T6 1500 grant_measure`: its output goes to stdout and `$SAMPLES_OUT`; timing.txt gets exactly one T6 line (no breach: unchanged PASS line; breach: `p95 <p1> ms, re-measured <p2> ms over 20 calls each (limit 1500 ms; region ap-south-1 on all) PASS|FAIL`; failed call: the line from `$TMP/T6.fail`). New `grant_measure <attempt>`: 20 calls as before (fresh UUID key per call, `credits:1`, same membership, probe admin token reused, `x-region: ap-south-1`), order IDs `VOL-T6-<runId>-<n>` / `VOL-T6-<runId>-r<n>`, 200 + `ok:true` + region checked on every call of both batches, `measure_fail T6 "… FAIL (call <n>: …)"` or `(re-measure call <n>: …)`, samples in `$TMP/T6.samples.<attempt>`, then `distribution T6 1500` and the p95 last; never calls `say`. A failed batch 1 is never re-measured (`confirm_on_breach`), ≤ 2 batches (40 calls). Header lines 5, 5j and the `nightly_green_self_test` header updated. Limits, `GRANT_RUNS`, pin unchanged. No other file touched.
- State: local: `seed-volume-guard.test.ts` 42/42 pass, `volume-timing.test.sh` self-test passes, `bash -n` ok (no shellcheck in this workspace), `pnpm lint` and `pnpm typecheck` 0 errors. **Green CI run 48942579742** (head a086fb3): every job success (lint, typecheck, unit, build, db, functions, scripts volume 1/2 and 2/2, web e2e, evidence summary).
- Assumptions: [Certain] the re-measure reuses the probe admin's session (tester A's case asserts exactly 2 pin-login calls). [Certain] the batch-1 failure line text is byte-identical to before (guard case green). [Likely] a failed-call line also appears in stdout/timing-samples.txt (via `measure_fail` + `confirm_on_breach`'s `measurement 1 failed FAIL` / `re-measure failed FAIL`), as for the DB gates; timing.txt still has one T6 line. [Uncertain] none.
- Next: verifier (S3) — check red run 48940177198 failed for tester A's stated reasons, green run 48942579742, diff of a086fb3 ⊆ `scripts/tests/volume-timing.test.sh`, no test weakened or edited, limits/pin/`GRANT_RUNS` unchanged, no secret or phone in new output. Then S4 hosted proof.

#### verifier · step S3 · 2026-12-12
- Read: design, tester A/B handoffs, runs 48940177198 (red), 48942579742 (green, a086fb3), diff fe5a0fc..4b1fba5
- Produced: nothing (read-only); recorded by the orchestrator
- State: PASS — red failed for the stated reasons (call counts, missing samples line), guard case green; green run all 11 jobs, the 6 T6 cases ran once in shard 2; each role touched only its own files, no test weakened, stub change opt-in and leak-free; implementation matches design §2; nightly-issue.ts lists the PASS line as excused; guards run before any network call; D-62 amendment matches. PR head 4b1fba5 also fully green (48943404841).
- Assumptions / open issues: [Certain] nit: the "breach then pass" case's message says the re-measure signs in again; it reuses the session (count still 2, test not weaker) — tester may reword later.
- Next: orchestrator — S4 hosted proof

#### orchestrator · step S4 · 2026-12-12
- Produced: `regression.yml` dispatch on `maint/t6-confirm`, target dev: run 48943551741 — **success** (regression (dev) and android e2e green).
- Hosted T6 breached and was excused: batch 1 p95 1562.2 ms (2 of 20 over), re-measured p95 1016.2 ms (0 of 20 over) → `T6 console-admin ledger.grant: p95 1562.2 ms, re-measured 1016.2 ms over 20 calls each (limit 1500 ms; region ap-south-1 on all) PASS`. So the confirm-on-breach path is proven on hosted dev, not only by the stubbed tests; 40 grants to volume member 1999.
- State: done
- Next: owner — merge PR #116 (before 07 touches `regression.yml` or the timing script)
