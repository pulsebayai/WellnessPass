# Issue #44 fix log
Branch `maint/44-cold-start` · design: `issue-44-fix-design.md` (owner approved 8 Dec 2026)

#### tester · red · 2026-12-08
**Read:** CLAUDE.md, architecture.md (Test paths, D-44, D-52), `issue-44-fix-design.md` incl. Owner rulings, `scripts/ci/android-e2e-run.sh`, `scripts/ci/android-e2e-diag.ts` (CLI parsing only), `scripts/tests/android-e2e-{diag.test.ts,wiring.test.sh}`, `scripts/tests/run.sh`, `.github/workflows/ci.yml` (unit job), the 16 flows, issue #44 comments (real `am_kill … remove task` line format).

**Produced:** commit `0c0edff` (`test:`), test paths only:
- `scripts/tests/android-e2e-guard.test.ts` (new, G1–G10) + `scripts/tests/__fixtures__/android-e2e-guard/` (`bin/adb` PATH stub recording `<kind> | <args>` and serving `<kind>.<n>` / `<kind>` answers; `device/` window/recents answers; `logcat/` signature, kill-reasons, other-package, late-kill, repeat, spaced).
- `scripts/tests/android-e2e-diag.test.ts`: new D1–D3 only (new helper `runWithGuard`; existing cases and `run()` untouched) + `__fixtures__/android-e2e-diag/guard.txt`.
- `scripts/tests/android-e2e-wiring.test.sh`: cases 11–14 added; case 10 amended per owner ruling (see below).
- `apps/mobile/.maestro/scripts/settle.js` (new) and the 16 flows: first `launchApp: {clearState: true, …}` → `- clearState` / `- runScript: scripts/settle.js` / `- launchApp` (bare, or with the same `permissions` map in checkin, checkin-permission, checkin-recovery, checkin-refusals, staff-checkin-member-view). Nothing else in the flows changed.
- CI pickup: `pnpm test` → `scripts/tests/run.sh` runs every `*.test.sh` and `node --test ./*.test.ts`, so the new file is picked up with no wiring change.

**CI red run:** `ci` run **48097504632** (workflow_dispatch on `maint/44-cold-start` at 0c0edff; `ci` triggers on pull_request / push to main / dispatch and no PR exists, so I dispatched it). `unit` job 147587681935 = failure; lint, typecheck, build, db = success. Node: 66 tests, 53 pass, 13 fail; mobile jest 314/314.
- G1–G10 (all 10): `guard did not start (exit 1, module missing): Error: Cannot find module '…/scripts/ci/android-e2e-guard.ts'` — module not written yet.
- D1, D2, D3: `no relaunch= field in the summary (diag exited 2; summary: "")` — diag rejects the unknown `--guard` (usage error).
- wiring 10: `SETTLE_URL missing or changed (argument line 4)`.
- wiring 11: `guard not started (node scripts/ci/android-e2e-guard.ts call count = 0, want 1)`.
- wiring 12: `diag call has no --guard $out/guard.txt`.
- wiring 13: `guard not found (scripts/ci/android-e2e-guard.ts)`.
- wiring 14: green on arrival (as designed); all other existing cases green.

**Existing tests touched:** only `android-e2e-wiring.test.sh` case 10 (owner ruling 8 Dec): heredoc gains `  -e SETTLE_URL="http://127.0.0.1:54390" \` after the SERVICE_ROLE_KEY line; the `--debug-output` / pipe checks move from line +5/+6 to +6/+7 (messages "argument line 6"); a mismatch on the SETTLE_URL line reports "SETTLE_URL missing or changed". Nothing removed or loosened. Header comment updated for cases 10–14.

**Assumptions:**
- [Likely] Guard contract choices not spelled out in the design (pinned in the test header, builder must follow): once listening it prints a stdout line containing `listening` and `127.0.0.1:<port>`; `--confirm-ms` is the only timing flag; **the 5 s window and the 30 s cooldown are measured on logcat timestamps** (G7 uses signatures 10 s / 40 s apart in logcat time, no 30 s sleeps); `#44 settle timeout <UTC ISO>…` goes to `--log` (diag counts it from guard.txt); GET `/` also 404.
- [Likely] G4 includes a FATAL EXCEPTION of pid P followed by a `remove task` kill of P → must not relaunch (the design's "a crash never matches"). G4–G6 end with a control signature that must relaunch exactly once, so the negatives cannot pass on a dead guard.
- [Likely] The stub recognises both `shell pidof x` and `shell "pidof x"`; the guard's focus check must use `dumpsys window` and settle must use `dumpsys activity recents` (as designed) or the stub answers nothing.
- [Certain] `settle.js` accepts only `http://127.0.0.1:<port>`, logs `settle: skipped` when `SETTLE_URL` is unset, throws on a failed call or a non-200 answer; flows stay green until the run script passes `SETTLE_URL`.
- [Uncertain] Maestro's standalone `- clearState` + bare `- launchApp` behave like `launchApp clearState` for permissions (design R4); only the android-e2e run on the builder's commit proves it.
- [Uncertain] G10's "127.0.0.1 only" probe uses the runner's first non-internal IPv4; with none it checks only the printed address.

**Next:** builder — `scripts/ci/android-e2e-guard.ts` (new), `scripts/ci/android-e2e-run.sh`, `scripts/ci/android-e2e-diag.ts` per the design; then verifier on a full green run, then the ≥ 5 android-e2e runs (acceptance 2).

#### builder · 2026-12-08
**Read:** CLAUDE.md, architecture.md (D-52, Test paths), `issue-44-fix-design.md` incl. Owner rulings, tester handoff above, `scripts/tests/android-e2e-{guard.test.ts,diag.test.ts,wiring.test.sh}` + `__fixtures__/android-e2e-guard/`, `apps/mobile/.maestro/scripts/settle.js`, `scripts/ci/android-e2e-{run.sh,diag.ts}`.

**Produced:** commit `8f9de45` (`build:`), source only:
- `scripts/ci/android-e2e-guard.ts` (new): binds 127.0.0.1 only, prints `#44 guard: listening on 127.0.0.1:<port>`; GET `/settle` polls `dumpsys activity recents` (`A=<uid>:<package>`) + `pidof` every 250 ms, 2 consecutive clear polls → 200 `{"settled":true,"ms"}`, 8 s bound → 200 `{"settled":false}` + `#44 settle timeout <ISO> ms=<n>` in `--log` + `::warning title=#44 settle timeout::`; any other path/method → 404. Tails `--logcat` from its size at start; signature = `Start proc`/`am_proc_start` of P → `am_kill`/`Killing` of P with reason exactly `remove task` within 5 s (logcat time) → after `--confirm-ms` (default 1500) `pidof` empty (exit 1) and `mCurrentFocus` not the package (an adb error or a missing focus line = no relaunch). Pids with `Process: <pkg>, PID: P` (FATAL) or `am_crash`/`am_anr` never match; each pid's kill is handled once; signatures run through one serial queue; 30 s cooldown on logcat time from the last relaunched kill; cap 3 → `::warning title=#44 relaunch cap::`. Only adb calls: `shell pidof`, `shell dumpsys window`, `shell dumpsys activity recents`, one `shell am start -W -a MAIN -c LAUNCHER -n <pkg>/.MainActivity`. Bind failure → `::warning title=#44 guard::…`, exit 1. Creates `--log` empty at start (so diag sees "captured, 0").
- `scripts/ci/android-e2e-run.sh`: guard backgrounded after the focus sampler (`guard_pid=$!`), `-e SETTLE_URL="http://127.0.0.1:54390"` after the SERVICE_ROLE_KEY line, `$guard_pid` added to the existing kill/wait, diag gets `--guard "$out/guard.txt"`; header comment updated. Exit stays `exit "$rc"`.
- `scripts/ci/android-e2e-diag.ts`: optional `--guard <file>`; with it the summary gains ` relaunch=<r> settle_timeout=<s>` (relaunch counts only `#44 relaunch <ISO> pid=<n>`), each failed group gets `-- guard lines in the window`; missing file → `guard log not captured`, counts 0. Without `--guard` output unchanged.

**Local:** `pnpm lint` 0, `pnpm typecheck` 0, `pnpm test` (node 66/66, mobile jest 314/314, all `*.test.sh` ok), `pnpm build` 0, `bash -n` run script ok, wiring 14/14 ok.

**CI:** `ci` run **48101601104** (dispatch at 8f9de45) = success, all jobs (unit, lint, typecheck, build, db, functions, web e2e).
**Android:** `android-e2e` run **48101606334** (dispatch at 8f9de45) = success, Maestro 16/16 passed; `#44 summary: flows=16 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=0`. 16 `/settle` calls, each `settled in 294–373 ms (2 polls)`; 0 `#44 relaunch`, 0 `settle timeout`, no guard bind warning. The 5 permission flows (checkin, checkin-permission, checkin-recovery, checkin-refusals, staff-checkin-member-view) all passed, so standalone `clearState` + `launchApp { permissions }` behaves as before (design R4). This is run 1 of the ≥ 5 for acceptance 2.

**Deviations from plan:** none in scope. Formatting choice: `LAUNCHER_START = ['am', 'start', '-W']` constant so Prettier keeps `'am', 'start'` on one line (wiring case 13 counts it per line).

**Assumptions:**
- [Likely] Every settle took exactly the minimum 2 polls, i.e. recents and pidof were already clear on the first poll after `clearState`. That matches design R3 (recents can be clear before the posted removal's kill runs), so settle alone may not close the race; the relaunch count over the ≥ 5 runs is what measures it.
- [Likely] An adb failure during confirm is treated as "unknown" and never relaunches (fail closed toward Maestro's own result).
- [Certain] Nothing secret is printed by the guard: it logs fixed text, pids, ms and ISO times only.

**Next:** verifier (red run 48097504632 vs green 48101601104 + android 48101606334; diff scope = the three source files; no test path touched), then the remaining ≥ 4 android-e2e runs on the last commit.

#### verifier · 2026-12-09
- State: **PASS** (read-only; orchestrator records). (1) red ci 48097504632 / unit 147587681935: 13 node + wiring 10–13 failed for the stated reasons; (2) green ci 48101601104 + android-e2e 48101606334 at 8f9de45; (3) diff scope: `test:` only test paths, `build:` only the three scripts/ci files + this log; wiring case 10 only gained the SETTLE_URL line; diag tests only added; 16 flows changed only their first launch, permissions maps unchanged; (4) guard 127.0.0.1 only, no pm clear/force-stop/kill, `exit "$rc"` kept, no new secret output, relaunch cannot match crash/ANR/live pid.
- Acceptance (≥ 5 consecutive, all Maestro 16/16):

| Run | Commit | `#44 summary:` |
|---|---|---|
| 48101606334 | 8f9de45 | flows=16 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=0 |
| 48111073597 | 424f3e6 | flows=16 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=0 |
| 48120644547 | 424f3e6 | flows=16 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=2 |
| 48130196268 | 424f3e6 | flows=16 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=2 |
| 48137041335 | 424f3e6 | flows=16 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=0 |

- Totals: relaunch 0; settle_timeout 4 (2 runs), always "Member wallet states" and "Staff access ended", the two flows after "Check-in recovery" (killApp + airplane toggle). Both flows passed. [Uncertain] cause: a leftover recents entry or a failing `dumpsys` call; ≈ 16 s per affected run. Not blocking; follow-up issue.
- Next: orchestrator applies the D-52 amendment (done in this PR: architecture.md, lock free) → reviewer → PR → owner merge OK → owner decides on the crash gate.

#### reviewer · 2026-12-09 (recorded by orchestrator)
- Findings: 1 Important, 6 Minor, 6 Nit. **I-1** (architecture.md said "no relaunch" and the D-52 amendment ran into the withdrawn list) **fixed** in this PR by the orchestrator, together with M-2's record (settle_timeout runs; relaunch never fired in CI; #44 stays open) and N-6. M-1, M-3..M-6 and N-1..N-5 → issue #71 (not blocking: M-4 needs an install failure, which already fails the job; M-5 needs a file read error; M-6 is a rare, loud failure).
- Next: PR → owner merge OK.
