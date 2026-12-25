# Maint: 11-queue-polish (R1.1 follow-up Track B1: read sequence, fresh refresh, rename)
Branch `maint/11-queue-polish` (from main 8d4df3d) · R1.1 follow-ups (roadmap Later, owner cut-off 24 Dec 09:33): 11-B F-1, NR-1, F-2 · Ruling: architect, 25 Dec 2026, owner default (standing instruction 22 Dec 23:09) · No lock needed (no migration, no architecture change) · Status: tests red, waiting for the builder

## 1. Ruling (architect, 25 Dec; owner default)
- **Files that change (source):** `apps/mobile/src/lib/useStaffQueue.ts`, `apps/mobile/src/components/queue/QueueScreen.tsx`. Tests (tester): `apps/mobile/src/lib/useStaffQueue.test.ts`, `apps/mobile/src/components/queue/QueueScreen.test.tsx` (append only). Docs: this file.
- **F-1 (per-read sequence number).** The hook keeps a `seq` counter that goes up when a read **starts** (a tick skipped because a read is in flight does not count). State carries `readSeq`, the number of the read whose rows are shown. The hook exposes `readSeq: number | null` and `startedSeq(): number`. `readStartedAt` is removed. `ownTap` stores `startedSeq()` at the tap. The rule is `readSeq > tapSeq`. The 10 s `acted` rule is unchanged.
- **NR-1 (fresh refresh).** `refresh(opts?: { fresh?: boolean })`. With `fresh`, if a read is in flight, wait for it and then read once more. It resolves after a read that started after the call. Only `closeTakeOver({ unconfirmed: true })` passes `fresh`. Every other caller and every read count stay as they are.
- **F-2.** Rename `onCancelSending` → `onCancelNoAnswer` (no test).
- No existing test is edited.

## 2. Steps (one loop: tester → builder → verifier)
- [x] **S1 tester (red).** New tests appended, existing tests unedited.
- [x] **S2 builder.** §1 in the two source files only. Unit job green, then a full green run (incl. `android e2e`, label `mobile-e2e`).
- [ ] **S3 verifier.** Red run failed for the reasons below. Full green run on the last commit. Diff ⊆ §1. No test edited or weakened. `mobile-native-unchanged` green.

## Handoff — tester, 25 Dec 2026 (S1)
**Read:** CLAUDE.md, architecture.md (D-53, D-57, D-70), roadmap Later (11-B NR-1/F-1/F-2), `useStaffQueue.ts`, `QueueScreen.tsx` (own-tap and takeover paths), both existing test files (11 B9 IR-1 / NR-1 cases).

**Produced:** commit `test: 11 maint queue polish (red)`. Appended tests only: 318 lines added, 0 changed.
- `useStaffQueue.test.ts`, new describe `useStaffQueue — read sequence (F-1) and fresh refresh (NR-1)`, 6 tests:
  1. F-1: one number per started read. `readSeq` is null before the first good read and equals the read whose rows are shown. Skipped in-flight ticks do not count. A refresh that reads counts. `readStartedAt` is absent. — **red**: `readSeq` is `undefined`, expected `null`.
  2. F-1: a failed read takes a number but keeps `readSeq` and the rows. — **red**: `startedSeq is not a function`.
  3. NR-1: `fresh` with nothing in flight → exactly one read, and it resolves with that read's rows. — **red**: `startedSeq is not a function`.
  4. NR-1: `fresh` with a held read → no second request until it settles, then exactly one more, and the promise waits for it. — **red**: `startedSeq is not a function`.
  5. NR-1: `fresh` while the held read **fails** → still exactly one more read, and the promise waits for it. — **red**: reads expected 3, received 2 (no follow-up read).
  6. Plain `refresh()` while in flight still skips: no extra read now or after the held read settles, and it resolves without waiting. — **green** today, as a guard.
- `QueueScreen.test.tsx`, new nested describe `11 maint queue polish: NR-1 poll in flight at the unconfirmed close; F-1 same-millisecond read`, inside the 11 B4 describe so it reuses its fixtures. It is inserted before the file's last `});`, and no existing line changed. 3 tests:
  1. NR-1: a poll is in flight when Keep is pressed after a no answer. The follow-up read shows 015 as now mine → focus goes to the card summary, never to "Take over". — **red**: "Take over" is focused at 150 ms, before any read that started after the close (`takeFocused()` expected false, received true).
  2. NR-1: the same, but the follow-up read still shows E2E Staff B → focus goes to "Take over" only after that read. — **red** for the same reason: focus moves before the follow-up read.
  3. F-1: a poll starts in the same millisecond as the own shake Mark served (frozen clock). The request gets no answer and the poll hangs until t = 22 100, past the 10 s rule. That poll shows 020 still mine. The first read started after the tap (t = 24 000) shows the visit gone → no notice. — **red**: the notice "Token 020 is no longer in the queue." is shown, because today's clock rule `readStartedAt >= at` counts the same-millisecond poll as the tap's read.

**Local runs (L-9):** both files together give 8 failed / 133 passed (the 8 are the new red tests above; every existing test passes). `pnpm lint` is clean. `scripts/tests/test-pitfalls.test.ts` gives 14/14. `pnpm typecheck` gives 24 errors, all in `useStaffQueue.test.ts` and all from the missing API: TS2339 `readSeq` ×10, TS2339 `startedSeq` ×11 and TS2554 `refresh(opts)` ×3. They go away once the builder adds the ruled API, and they are expected in the red run.

**CI red:** PR #159 (draft, label `mobile-e2e`) · run 51739166182 (head b175185) · `unit` job 159945867377: failure, Test Suites 2 failed / 67 passed, Tests 8 failed / 1108 passed. The 8 failures are exactly the 8 red tests above, for the reasons above. The `typecheck` errors are the expected missing-API ones. android-e2e runs 51739166200 (completed) and 51739173085 (label run) were not read; this change touches tests only.

**State:** S1 done. The builder may start S2.

**Assumptions:**
- [Likely] The sequence base is not pinned. The tests compare numbers only relative to each other, so a counter starting at 0 or 1 both pass.
- [Likely] The ruling's "resolves after a read that started after the call" also covers a held read that **fails**: the one follow-up read still runs (test 5).
- [Certain] F-2 has no test, as ruled.
- [Certain] No testIDs are needed. The tests use the existing `takeover-keep`, `takeover-confirm`, `queue-owner-tea-015`, `queue-card-shake-020`, `queue-action-shake-020` and `queue-notice`.

**Next:** builder S2 (the two source files only), then verifier S3.

## Deviations from plan
None.

## Handoff — builder, 25 Dec 2026 (S2)
**Read:** CLAUDE.md, architecture.md (D-53, D-57, D-70), roadmap, this file (ruling §1 + tester handoff), `useStaffQueue.ts`, `QueueScreen.tsx`, the new tests in both test files.

**Produced:** commit a162dbb `build: 11 maint queue polish` (2 files, +81/−45, only the two §1 source files; no test path touched, no testID added).
- `useStaffQueue.ts` (F-1): `seq` ref incremented when a read starts (a tick or refresh that finds this center's read in flight starts none and takes no number); state `readSeq` set by a good read to its own number (a failed read keeps it; reset to null with the center); `startedSeq()` exposed; `readStartedAt` removed.
- `useStaffQueue.ts` (NR-1): `refresh(opts?: { fresh?: boolean })`. Without `fresh` unchanged (skip while in flight, resolve at once). With `fresh`: while this center's read is in flight, await it (it never rejects); if that read started after the call, it answers and the promise resolves; otherwise read once more and resolve after it. Held-read failure is covered (tester test 5). The in-flight read's promise and number are kept in a `flight` ref; polling, skip-while-in-flight and every other caller's read count are unchanged.
- `QueueScreen.tsx`: `ownTap` stores `queueRef.current.startedSeq()` at the tap (send, retry, cancel tap); the own-read rule is `readSeq > tapSeq` (10 s `acted` rule unchanged); only `closeTakeOver({ unconfirmed: true })` calls `refresh({ fresh: true })`, focus is chosen after it settles; F-2 `onCancelSending` → `onCancelNoAnswer` (prop `onNoAnswer` unchanged).

**Local:** `pnpm lint` clean, `pnpm typecheck` 0 errors, mobile jest 69 suites / 1116 tests pass (incl. the 8 red ones and all 11 queue tests).

**CI green (attempt 1, no re-runs):** `ci` 51746803836 on a162dbb: success, every job (unit incl. `mobile-native-unchanged` ok, typecheck, lint, build, db, functions, web e2e, web-app e2e, scripts volume 1/2 + 2/2, evidence summary). `android-e2e` 51746803833 on a162dbb: success, 26/26 flows, `E2E APK: built and stored` (cold build, mobile source changed), `#44 summary: flows=26 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=6`.

**State:** S2 done. Fix attempts used: 0.

**Assumptions:**
- [Certain] The sequence counter is per hook instance, monotonic across centers; `readSeq` resets to null on a center switch, so a tap number never matches a read of another center.
- [Likely] A poll tick that starts a read between the `fresh` call and the end of the held read counts as "a read that started after the call" (resolves on it, no extra read), which keeps read counts unchanged.

**Next:** verifier S3 (red run 51739166182 / unit 159945867377; green runs 51746803836 + 51746803833).
