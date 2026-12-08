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
