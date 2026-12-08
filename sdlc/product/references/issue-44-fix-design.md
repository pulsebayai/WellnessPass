# Issue #44 fix design: settle before launch + guarded relaunch
Architect · 8 Dec 2026 · branch `maint/44-cold-start` (from main 5dccf16) · Status: proposed (owner decides; not approved)
Inputs: issue #44 comments (4 classified hits), owner decision 8 Dec 18:46 IST, `scripts/ci/android-e2e-run.sh`, `scripts/ci/android-e2e-diag.ts`, `scripts/tests/android-e2e-{diag.test.ts,wiring.test.sh}`, `apps/mobile/.maestro/` (16 flows with `launchApp clearState: true`, `config.yaml` = `flows: "*.yaml"`, one `maestro test apps/mobile/.maestro` process, run script line 76).

## Cause (as classified)
`launchApp clearState` = `pm clear` then launch, back to back inside Maestro. `pm clear` removes the package's recent tasks **asynchronously**; when that removal runs after the new process started (~1 s later), system_server kills the new pid (`am_kill … remove task`, 22–45 ms after `Start proc`). The launcher keeps focus, no app pid exists, and the flow waits 60 s for `phone-input`.

## Recommendation: (b) + host helper, with (a) as the safeguard
1. **Settle (owner item 1).** In each of the 16 flows, replace `launchApp: { clearState: true, … }` with three steps, keeping each flow's `permissions` exactly as today:
   `- clearState` → `- runScript: scripts/settle.js` → `- launchApp: { permissions: … }` (or bare `- launchApp` where the flow had no permissions).
   `settle.js` (GraalJS, no shell) calls `http.get(SETTLE_URL + '/settle')`. `SETTLE_URL` is a new `maestro -e` value, `http://127.0.0.1:54390` (outside the Supabase ports 54320–54329 and the runner's ephemeral range <54000). The URL must be loopback; anything else throws. If `SETTLE_URL` is unset (a local `pnpm test:e2e:android`), the script logs `settle: skipped` and does nothing. If it is set and the call fails, or the answer is not 200, the script throws, so the flow fails loudly.
   The helper's `/settle` polls `adb shell dumpsys activity recents` and `pidof com.pulsebay.wellnesspass` every 250 ms. It returns `{settled:true,ms}` once 2 consecutive polls show no task and no pid for the package. The total bound is 8 s, then it returns `{settled:false}` and logs `#44 settle timeout`. A timeout returns 200, so the flow continues and the safeguard covers it. This is a polled wait, not a fixed sleep. The helper never clears, stops or starts the app.
2. **Guarded relaunch (owner item 2).** The same Node process (`scripts/ci/android-e2e-guard.ts`, backgrounded by the run script before `maestro test`) tails `test-results/logcat-stream.txt`. It acts only on the **launch-race signature**, which has three parts:
   - `Start proc <P>:com.pulsebay.wellnesspass/` (or `am_proc_start`) for pid P;
   - then `am_kill [.., P, com.pulsebay.wellnesspass, .., remove task]` within 5 s;
   - then, after a 1.5 s confirm delay, `pidof` is empty **and** `mCurrentFocus` is not our package.
   When it sees the signature it runs `adb shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n com.pulsebay.wellnesspass/.MainActivity` **once for that pid**. It then writes `#44 relaunch <UTC ISO> pid=<P>` to `test-results/guard.txt` and prints `::warning title=#44 relaunch::…`. There is a 30 s cooldown (≈ once per flow launch) and a cap of 3 per suite; beyond the cap it prints `::warning title=#44 relaunch cap::` and stops relaunching.
   - A crash (`FATAL`, `am_crash`, kill reason `crash`), an ANR, a hang with a live pid, `stop …`/`clear data` kills and other packages never match. Those cases still fail the flow, and diag still counts them.
   - The flow boundary does not need to be known: the guard keys on the killed pid. Diag attributes each guard line to a flow by its timestamp window, as it already does for logcat.
3. **Reporting.** Diag gets `--guard test-results/guard.txt`. With it, the summary becomes `#44 summary: flows= failed= phone_input= crash_anr= relaunch=<r> settle_timeout=<s>`. Without it, the summary format is unchanged, so the existing anchored test stays as it is. Each failed flow's group lists the guard lines inside its window. The job still exits with Maestro's code.

### Rejected options
| Option | Why not |
|---|---|
| (a) watcher relaunch only | Treats the symptom: the race stays and every hit costs a relaunch. It also does not meet owner item 1. It is kept as the safeguard. |
| (b) split with a fixed sleep or `waitForAnimationToEnd` | Owner rejected fixed sleeps. There is no observable UI state for "task removed". |
| (c) one `maestro test` per flow, with adb `pm clear` + wait in the run script | It removes the race just as well, but costs a Maestro session start per flow (≈10–20 s × 16). It also breaks the single JUnit file and the single console that diag parses, and rewrites the run loop and the diag parsing. **Fallback** only if Maestro `http` cannot reach the host helper (Risk 2). |
| Warm-up launch, emulator `ram-size` | Withdrawn by the owner (D-52); not reintroduced (wiring case 8 still guards `ram-size`). |
| Shared subflow `launch-clean.yaml` | A per-flow `permissions` map is not reliably parametrisable. Wiring case 9 forbids `subflows/`. Three inline lines are clearer. |

## Files that change
**Tester (test paths; owner approved flow edits for this fix):**
- `apps/mobile/.maestro/{access-changed,checkin-permission,checkin-recovery,checkin-refusals,checkin,member-wallet-offline,member-wallet-states,member-wallet,offline,pin-change,session-restore,signin-member,signin-staff,staff-checkin-member-view,staff-member-view,staff-multi-center}.yaml`. Only the first `launchApp` changes; later `launchApp`/`stopApp` steps stay untouched.
- `apps/mobile/.maestro/scripts/settle.js` (new).
- `scripts/tests/android-e2e-guard.test.ts` (new), `scripts/tests/__fixtures__/android-e2e-guard/` (new: `adb` PATH stub that records calls and serves scripted `pidof`/`dumpsys window`/`dumpsys activity recents` answers; logcat fixtures).
- `scripts/tests/android-e2e-diag.test.ts` (new cases only), `scripts/tests/__fixtures__/android-e2e-diag/guard.txt` (new).
- `scripts/tests/android-e2e-wiring.test.sh`: new cases, plus the case 10 amendment.

**Builder (source/CI):** `scripts/ci/android-e2e-guard.ts` (new), `scripts/ci/android-e2e-run.sh`, `scripts/ci/android-e2e-diag.ts`. No workflow change (Node 22 is already set up). No app code, native or `app.json` change.

**Not in this PR:** the crash gate, and `architecture.md` (the orchestrator applies the D-52 amendment below at merge).

## Red tests first (tester; expected red in the `unit` job)
`android-e2e-guard.test.ts` spawns the guard with the stub `adb` first on PATH, `--logcat <tmp>`, `--port 0` (the test reads the port the guard prints) and short `--confirm-ms`. All cases are red because the guard module does not exist. Each test must assert that the failure is not only `MODULE_NOT_FOUND` where it checks a refusal, as the diag test does. Cases:
- G1: signature (Start proc P, `remove task` for P within 5 s, stub: no pid, launcher focus). Expect exactly one recorded `am start … com.pulsebay.wellnesspass/.MainActivity`, a `#44 relaunch … pid=P` line and a `::warning title=#44 relaunch::`.
- G2: live pid at the confirm time. Expect no `am start`.
- G3: focus on our package. Expect no `am start`.
- G4: kill reasons `crash`, `anr`, `stop com.pulsebay.wellnesspass`, `clear data`, plus a `FATAL EXCEPTION` for our package. Expect no `am start`.
- G5: `remove task` for another package's pid. Expect no `am start`.
- G6: `remove task` more than 5 s after Start proc. Expect no `am start`.
- G7: the same pid twice, and a second signature inside 30 s. Expect one relaunch. Five spaced signatures give 3 relaunches plus `#44 relaunch cap`.
- G8: `/settle` with recents listing our task for 3 polls and then none. Expect 200 `{"settled":true}`.
- G9: recents never cleared. Expect 200 `{"settled":false}` within ≤ 8.5 s and a `#44 settle timeout` line.
- G10: the stub log never holds `pm clear`, `am force-stop`, `am crash` or `kill`. The server binds 127.0.0.1 only, and an unknown path gets 404.

`android-e2e-diag.test.ts` (new cases, red with an assertion failure "no relaunch= field"):
- D1: `--guard` with 1 relaunch and 1 settle timeout. Expect the summary to end with `relaunch=1 settle_timeout=1`.
- D2: a relaunch line inside a failed flow's window appears in its group.
- D3: `--guard` given but the file is missing. Expect `relaunch=0 settle_timeout=0` and "guard log not captured", exit 0.
- The existing `SUMMARY` case is unchanged (no `--guard`).

`android-e2e-wiring.test.sh` (red: "guard not started" / "SETTLE_URL missing"):
- 11: `node scripts/ci/android-e2e-guard.ts --logcat "$out/logcat-stream.txt" --port 54390 --log "$out/guard.txt" --package com.pulsebay.wellnesspass` is backgrounded after the logcat stream and before `maestro test`, and is killed and waited with the other background jobs.
- 12: the diag call adds `--guard "$out/guard.txt"`.
- 13: the guard script has exactly one `am start` and no `pm clear`/`force-stop`/`am crash`.
- 14: no flow has `clearState: true` under `launchApp`. Each of the 16 flows has `- clearState`, then `runScript … scripts/settle.js`, then `launchApp`, in that order, before the first `extendedWaitUntil`.
- Case 10 amended: a sixth argument line `  -e SETTLE_URL="http://127.0.0.1:54390" \` after the `SERVICE_ROLE_KEY` line, verbatim. This is still an exact-match guard.
- Case 7 is unchanged (the run script itself still never starts or clears the app).
- Case 14 is green on arrival. `settle.js` is a no-op until the run script passes `SETTLE_URL`, so the flows stay green on the test commit.

## Acceptance
1. The full green CI run on the PR's last commit (`unit` including the scripts tests, lint, typecheck, build).
2. **≥ 5 consecutive** android-e2e runs on the last commit (label `mobile-e2e` / `workflow_dispatch`, nightly allowed), each Maestro exit 0 with `#44 summary: … phone_input=0 crash_anr=0 relaunch=<r> settle_timeout=<s>`. A run with `phone_input>0` resets the count.
3. Relaunches are reported, not hidden. The verifier records each run's `relaunch`/`settle_timeout` with the run id in plan/issue #44. `relaunch>0` is allowed: it is the safeguard working, and the `::warning` and the flow's diag window show it. If relaunch > 0 in ≥ 2 of the 5 runs, the settle signal is not sufficient and goes back to the architect.
4. Then the owner decides on the crash gate (separate change).

## Risks
- R1 [Certain] The relaunch cannot mask a crash, ANR or hang. It requires a `remove task` kill of a pid started < 5 s earlier, no live pid and launcher focus. Crash and ANR lines are still counted by diag.
- R2 [Uncertain] Maestro's GraalJS `http` client read timeout may be shorter than 8 s. Mitigation: the bound stays ≤ 8 s. If calls time out in CI, lower the bound to 5 s. If the host is unreachable from `runScript`, switch to option (c).
- R3 [Uncertain] "No task in recents" may become true before the posted removal's kill runs. The safeguard covers that gap, and the acceptance relaunch count measures it.
- R4 [Likely] A standalone `clearState` followed by `launchApp` keeps today's semantics: clear, then permissions applied on launch (the default is all-allow when unspecified, as today), then launch. The verifier checks every flow keeps its exact `permissions` map.
- R5 [Likely] A relaunch while Maestro's own launch is still in flight only brings the existing task to front (harmless).
- R6 [Likely] Runtime: about 0.5–1.5 s of settle per flow, so ≤ 25 s per suite. The guard's cost is negligible.
- R7 [Uncertain] If the race persists after a relaunch (killed again), the flow fails with `phone_input=1`. That outcome is visible, not retried further, per the owner's "once".
- R8 [Likely] Port 54390 is free on the runner. A bind failure makes the guard exit and print `::warning title=#44 guard::`, and `settle.js` then throws, so every flow fails loudly rather than silently losing the fix.

## D-52 amendment text (orchestrator applies at merge; architect does not hold the architecture lock)
Append to the D-52 decision-log row, "Decision" cell:
> **Amended 2026-12-0x (owner 8 Dec, #44 fix PR):** the race is classified (4 hits: `pm clear` async task removal kills the freshly started pid, `am_kill … remove task`). Flows replace `launchApp clearState` with `clearState` → `runScript scripts/settle.js` → `launchApp`; `settle.js` calls the run script's loopback helper (`scripts/ci/android-e2e-guard.ts`, `SETTLE_URL=http://127.0.0.1:54390`, no-op when unset), which polls `dumpsys activity recents` + `pidof` until the package has no task and no pid (bounded 8 s, timeout logged, never a fixed sleep). The same helper relaunches the app once (`am start … .MainActivity`) only on the launch-race signature (Start proc P → `remove task` kill of P within 5 s → no pid and launcher focus after 1.5 s; 30 s cooldown, cap 3/suite), logged as `#44 relaunch` and counted in `#44 summary: … relaunch= settle_timeout=`; crashes, ANRs and hangs with a live pid never match and still fail. The job still exits with Maestro's code; warm-up launch and `ram-size` stay withdrawn; crash gate still report-only (owner decides after ≥ 5 consecutive runs with `phone_input=0 crash_anr=0`).

And in "Release & regression policy" item 1, after "the job always exits with Maestro's code.":
> From the #44 fix: flows settle before launch through the guard's loopback `/settle`, and the guard relaunches once only on the `remove task` launch-race signature (`#44 relaunch`, counted in the summary).

## Owner rulings (8 Dec 2026, 21:1x IST)
- Design approved as written (settle before launch + guarded relaunch).
- Owner-approved change to an existing test: `scripts/tests/android-e2e-wiring.test.sh` case 10 gains the required sixth argument line `-e SETTLE_URL=…` (stricter, nothing removed). Flow YAML changes (first `launchApp` in each of the 16 flows) were approved earlier (owner, 8 Dec 18:46).
