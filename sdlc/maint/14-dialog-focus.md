# Maint: 14-dialog-focus (web dialogs: only the top dialog handles keys, no lost key press)
Branch `maint/14-dialog-focus` (from main 8d4df3d) · R1.1 follow-up Track A, batch W-FOCUS (14-B follow-ups F-1 stacked dialogs + F-2 lost key press; roadmap "14-B follow-ups", owner cut-off 24 Dec 09:33) · Architect ruling 25 Dec, owner default (standing instruction 22 Dec 23:09) · No lock needed (no migration, no architecture.md change) · Status: tests written (red), awaiting builder

## 1. Problem
- **F-1 stacked dialogs.** With two web dialogs open (e.g. the idle "Still there?" dialog over the staff Queue's More sheet, or the cancel sheet over the token's one-row sheet), `useWebDialog.web.ts` `onKey` runs for every open dialog: one Escape calls every dialog's `onEscape` (both close), and Tab / Shift+Tab can be pulled into a lower dialog ("Tab can stick under the idle dialog").
- **F-2 lost key press.** A key press within ~0.3 s of opening the cancel sheet from the token menu is lost (owner 24 Dec; the 24 Dec test wait c6c1a1f works around it in `staff-cancel.spec.ts` and stays).

## 2. Ruling (architect, 25 Dec; owner default)
**Root cause:** a closing react-native-web Modal keeps its `ModalFocusTrap` active through its 250 ms slide-out, and BottomSheet's 150 ms title-focus timer can steal focus from the control the user just moved to.

**Fix (native behaviour identical):**
- `apps/mobile/src/lib/useWebDialog.web.ts`: `onKey`'s first line is `if (!onTop()) return;`. The Escape keyup swallow stays per entry, and only the top sets it. The hook returns `true`.
- `apps/mobile/src/lib/useWebDialog.ts`: the native hook returns `false`, return type `boolean`, still calls no React hook.
- `apps/mobile/src/lib/webProps.ts`: new `webSheetProps(visible)` = the shared frozen `{}` (as every native helper).
- `apps/mobile/src/lib/webProps.web.ts`: `webSheetProps(visible)` = `visible ? EMPTY : frozen { animationType: 'none' }` (shared frozen objects), so a closing web sheet drops at once with its focus trap.
- `apps/mobile/src/components/BottomSheet.tsx`: `const webOwnsTitleFocus = useWebDialog(...)` moved above the focus effect; the open branch becomes `if (!webOwnsTitleFocus) timer = setTimeout(…)` (the close branch is unchanged); `{...webSheetProps(visible)}` appended to `<Modal>` after `accessibilityLabel`.

## 3. Files that change
Source (builder): `apps/mobile/src/lib/useWebDialog.web.ts` · `apps/mobile/src/lib/useWebDialog.ts` · `apps/mobile/src/lib/webProps.ts` · `apps/mobile/src/lib/webProps.web.ts` · `apps/mobile/src/components/BottomSheet.tsx`.
Tests (tester, this commit): `apps/mobile/src/lib/useWebDialog.web.test.ts` (append (15)–(17)) · `apps/mobile/src/lib/useWebDialog.test.ts` (new) · `apps/mobile/src/lib/webProps.test.ts` (append) · `apps/mobile/src/lib/webProps.web.test.ts` (append) · `apps/web/e2e/web-app/staff-cancel.spec.ts` (new case) · `apps/web/e2e/web-app/idle.spec.ts` (new describe) · `scripts/tests/web-app-source.test.ts` (approved aligned edit, below) · this file.
No migration, function, workflow, native dependency or `app.json` change; no testID needed.

**Approved aligned edits to existing tests (listed for the verifier and the PR body):**
1. `scripts/tests/web-app-source.test.ts` l.154: the `lib/webProps.web.ts` export list gains `'webSheetProps'` (9 names). Architect-approved (ruling 25 Dec); the list pins the module's exports, so a new export must be added; nothing removed.
2. `apps/web/e2e/web-app/staff-cancel.spec.ts` `beforeAll`: `pinLoginBudget.prepare(7)` → `prepare(8)` (one more sign-in for the new case; pacing only, no assertion changed).

## 4. Tests first (this commit)
- jest `useWebDialog.web.test.ts` (15) stacked: one Escape calls only the top's `onEscape`; its keyup is swallowed once (the second passes to RNW); after the top closes, the lower dialog gets the next Escape. (16) stacked: Tab / Shift+Tab wrap only inside the top dialog; the lower dialog focuses nothing. (17) the web hook returns `true`, open or closed.
- jest `useWebDialog.test.ts` (new, native): resolves to `useWebDialog.ts`; returns exactly `false` for open and closed, called outside a component (a hook call would throw), never calls `onEscape` or the title.
- jest `webProps.test.ts` native `webSheetProps(true|false)` = the shared frozen `{}`; spread adds nothing.
- jest `webProps.web.test.ts` `webSheetProps(true)` = frozen `{}` (same object per call); `webSheetProps(false)` = exactly frozen `{ animationType: 'none' }` (same object per call); spread after the Modal props overrides `slide` only when closing.
- Playwright `staff-cancel.spec.ts` "reason picker by keyboard, no wait (F-2)" (all 3 projects; pool staff + pool member at a throwaway centre; `refund:false`): open the cancel sheet from the token menu, wait only for the title focus, then chip + Enter and primary + Enter at once → toast, exactly one POST (`reason` = the chip, `refund:false`), visit cancelled, only the debit.
- Playwright `idle.spec.ts` new describe (all 3 projects; Tab walk skipped in WebKit): pool staff, More sheet open, 28:30 → idle warning on top; Tab ×6 and Shift+Tab ×2 stay inside the idle dialog; one Escape closes only the idle dialog; the More dialog (named "More") is still visible 1 s later; still signed in.

## 5. Steps (single loop: one `test:` commit, one red run, one builder pass, one green run (incl. `mobile-e2e` android), one verifier pass)
- [x] **T1 tester (red).** Tests above; local unit red; push; draft PR + `mobile-e2e` label; red confirmed in CI (`unit`, `web-app e2e`).
- [x] **B1 builder.** §2 only, files ⊆ §3 source list.
- [ ] **V1 verifier.** Red run failed for the stated reasons; full green run of the last commit incl. `android e2e` and `mobile-native-unchanged`; diff ⊆ §3; only the two approved aligned edits to existing tests.

## Handoff log
### 2026-12-25 · tester · T1 red (batch W-FOCUS)
- **Read:** CLAUDE.md, architecture.md, roadmap.md (14-B follow-ups), architect ruling 25 Dec (§2), `useWebDialog(.web).ts`, `webProps(.web).ts`, `BottomSheet.tsx`, their tests, `staff-cancel.spec.ts`, `idle.spec.ts`, `test-utils/staff.ts`, `scripts/tests/web-app-source.test.ts`.
- **Produced:** commit 2bf8ade `test: 14 maint dialog focus (red)` (files in §3, tests in §4); draft PR #158 with label `mobile-e2e` (added before any further push).
- **Red, local:** jest 9 failed / 86 passed in `src/lib/useWebDialog*`, `src/lib/webProps*`; `node --test scripts/tests/web-app-source.test.ts` fails only "export names of the S6 shims match their contracts" (`webSheetProps` missing). lint and typecheck 0 errors; `test-pitfalls` 14/14.
- **Red, CI run 51739067678 (ci, head 2bf8ade):**
  - `unit` job 159945559479 (failure): 9 failed / 1108 passed, exactly the new jest cases. Reasons: (15) the lower dialog's `onEscape` is called (expected 0 calls, received 1); (16) the lower dialog's first control is focused on Tab (expected 0 calls, received 1); (17) the web hook returns `undefined`, not `true`; native `useWebDialog` returns `undefined`, not `false`; `webSheetProps` missing (5 cases: `typeof` is "undefined" / "is not a function"). The scripts step did not run after the mobile failure (no `--no-bail`); its red is proven locally (above).
  - `web-app e2e` job 159945559698 (failure): 6 failed / 347 passed / 20 skipped, exactly the 2 new cases in all 3 projects. Reasons: `idle.spec.ts:629` "More sheet open + idle warning…": after one Escape the More dialog is gone (`one Escape closes only the top dialog: the More sheet is still open`, element not found; the Tab walk before it passed in chromium/desktop); `staff-cancel.spec.ts:223` "reason picker by keyboard, no wait (F-2)": the toast `Token NNN cancelled.` never appears within 15 s (a key press is lost).
- **State:** red confirmed for the stated reasons; awaiting builder (B1). Android run for 2bf8ade (label) not needed for red.
- **Assumptions:** [Likely] the F-2 Playwright case may be timing-sensitive on a fast runner (the race is ~0.3 s); it failed in all 3 projects here. [Certain] the idle Tab walk is skipped in WebKit by design (WebKit skips buttons on Tab). [Certain] no testID needed.
- **Next:** builder implements §2 only (5 source files); verifier then checks red run 51739067678 (jobs above), a full green run incl. `android e2e` and `mobile-native-unchanged`, diff ⊆ §3, and the two approved aligned edits only.

### 2026-12-25 · builder · B1 (batch W-FOCUS)
- **Read:** CLAUDE.md, architecture.md, roadmap.md (14-B follow-ups), this file (§2 ruling, §3, tester handoff), the 5 source files, the new/extended tests.
- **Produced:** commit 898252b `build: 14 maint dialog focus`, exactly the 5 §3 source files: `useWebDialog.web.ts` (`onKey` first line `if (!onTop()) return;`, keyup swallow stays per entry and is set only by the top; returns `true`); `useWebDialog.ts` (native returns `false`, type `boolean`, no React hook); `webProps.ts` `webSheetProps` (shared frozen `{}`); `webProps.web.ts` `webSheetProps` (`visible ? EMPTY : frozen { animationType: 'none' }`, shared objects); `BottomSheet.tsx` (`close` + `webOwnsTitleFocus = useWebDialog(...)` moved above the focus effect, open-branch timer only if `!webOwnsTitleFocus`, close branch unchanged; `{...webSheetProps(visible)}` after `accessibilityLabel` on `<Modal>`). No test path touched, no testID, no accessibility prop, no native dep or `app.json` change.
- **Local:** `pnpm lint` 0, `pnpm typecheck` 0, mobile jest 70/70 suites, 1117/1117 (a first full run had 123 failures in one suite and passed unchanged on the next two runs; not reproduced, logged as load flake); `scripts/tests/run.sh fast` rc 0.
- **Green, attempt 1, no re-run:** ci 51747905487 success (all jobs; `unit` 159974904998 incl. `mobile-native-unchanged` ok, fingerprint f52c692 unchanged; `web-app e2e` 159974904951: 353 passed / 20 skipped / 0 failed, incl. the F-1 idle and F-2 staff-cancel cases in all 3 projects); android-e2e 51747905424 success (job 159973802085: 26/26 flows, `#44 summary: … failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=0`; E2E APK built fresh because the mobile source changed).
- **Deviations from plan:** none.
- **State:** B1 done; fix attempts used 0 of 3.
- **Assumptions:** [Certain] native behaviour identical (native hook returns `false`, so the 150 ms title timer still runs; `webSheetProps` native = shared `{}`). [Likely] the eslint `react-hooks/exhaustive-deps` rule does not flag `webOwnsTitleFocus` (lint 0 with `--max-warnings=0`); it is a per-platform constant.
- **Next:** verifier V1: red run 51739067678 (jobs `unit` 159945559479, `web-app e2e` 159945559698), green ci 51747905487 + android-e2e 51747905424 on 898252b, diff ⊆ §3, only the two approved aligned test edits.
