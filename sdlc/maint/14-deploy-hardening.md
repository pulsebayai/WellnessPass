# Maint 14-deploy-hardening
Branch: `maint/14-deploy-hardening` (from main 8d4df3d) · R1.1 follow-up Track C (roadmap "14-A follow-ups": deploy precheck `prj_` format; console "Web (Vercel)" step fails open like #151 fixed for the web app) · No lock needed (no migration, no architecture.md change).

## Steps (each single: CI workflow change, never batched)
- [ ] C1 — `deploy.yml` step 0 validates the format of `VERCEL_WEB_APP_PROJECT_ID`
- [ ] C2 — console step "Web (Vercel)" fails closed

## Ruling C1 (architect, 25 Dec; owner default (standing instruction 22 Dec 23:09))
In `.github/workflows/deploy.yml` step 0 ("Web-app config precheck"), after the empty check of `VERCEL_WEB_APP_PROJECT_ID`:
```
project_re='^prj_[A-Za-z0-9]+$'
[[ "$VERCEL_WEB_APP_PROJECT_ID" =~ $project_re ]] || { echo "::error::web-app config invalid for $TARGET: VERCEL_WEB_APP_PROJECT_ID (expected prj_ + letters/digits)"; exit 1; }
```
Prints no value. Applies on every target (dev, staging, prod).

**Test first:** new case 21 in `scripts/tests/web-app-wiring.test.sh`.
**Approved aligned edit (existing test):** case 8, `PLANT_PRJ='prj_planted_7f3aZq1'` → `'prj_planted7f3aZq1'` (the inner underscore fails the new rule; the value keeps its `planted` marker, so case 8's no-value checks are unchanged in strength). Listed in the PR body.

## Ruling C2 (architect, 25 Dec; owner default (standing instruction 22 Dec 23:09))
In `.github/workflows/deploy.yml` step "Web (Vercel)", additions only, no `pipefail`:
- right after `npx --yes vercel@68.0.0 deploy --prebuilt $PROD_FLAG --token "$VERCEL_TOKEN" | tee /tmp/vercel.txt`:
  `[ "${PIPESTATUS[0]}" -eq 0 ] || { echo "::error::Web deploy: vercel deploy failed"; exit 1; }`
- right after `url=$(grep -Eo 'https://[a-z0-9.-]+\.vercel\.app' /tmp/vercel.txt | head -1)`:
  `[ -n "$url" ] || { echo "::error::Web deploy: no deployment URL captured"; exit 1; }`

**Test first:** new case 22 in `scripts/tests/web-app-wiring.test.sh` (stubs as case 19).
**Approved aligned edit (existing test):** case 18, the R39 byte-equality check of "Web (Vercel)" (`grep -Fxv` exclusion list, ~l.728–731) gains exactly these two new lines (10-space indent as in the step); every other line of the step stays pinned to main's. Listed in the PR body.

## Files that change
- C1: `scripts/tests/web-app-wiring.test.sh` (tester), `.github/workflows/deploy.yml` (builder, step 0 only).
- C2: `scripts/tests/web-app-wiring.test.sh` (tester: case 22 + header, case 18 aligned exclusion), `.github/workflows/deploy.yml` (builder, "Web (Vercel)" two lines only), this file.

## AC → test map
| AC | Test |
|---|---|
| C1-a malformed id (`prj_`, `prj-…`, `PRJ_…`, no prefix, leading space, inner `_`, trailing newline) → non-zero exit + exactly the fixed `::error::` line, on dev, staging and prod | `web-app-wiring.test.sh` case 21 |
| C1-b no planted value and no "present" line in stdout, stderr, step summary, `$GITHUB_OUTPUT`/`$GITHUB_ENV` | case 21 |
| C1-c valid `prj_` + letters/digits → exit 0 on every target | case 21 (and case 8 with the aligned value) |
| C1-d empty id still reports "missing" (empty check first), never "invalid" | case 21 |
| C1-e the invalid line is fixed (one distinct line per target over all shapes) | case 21 |
| C2-a both ruled lines present, each right after its anchor line (`… \| tee /tmp/vercel.txt`, `url=…`), once each; no pipefail | case 22 (static) |
| C2-b vercel deploy exits non-zero (with or without a URL in its output) → step non-zero + exactly `::error::Web deploy: vercel deploy failed`, on dev, staging, prod | case 22 |
| C2-c deploy exits 0 with no URL → exit 1 + exactly `::error::Web deploy: no deployment URL captured`, no value printed | case 22 |
| C2-d in every failure: no "Deployed " summary line, no alias API call (v13 lookup / alias POST), no planted value in the summary | case 22 |
| C2-e URL printed → exit 0, summary `Deployed <url>` (unchanged behaviour) | case 22 |
| C2-f the ::error:: lines are fixed: exactly two distinct over all targets and causes | case 22 |
| C2-g "Web (Vercel)" otherwise byte-equal to main's | case 18 R39 (aligned exclusion) + case 12 subsequence |

## Session log

### Tester — C1 tests (red), 25 Dec
- **Read:** CLAUDE.md, architecture.md (Environments & deploy, D-71 (h), Test paths), roadmap.md (14-A follow-ups), `deploy.yml` step 0, `web-app-wiring.test.sh` cases 8 and 19–20.
- **Produced:** case 21 + header lines in `scripts/tests/web-app-wiring.test.sh`; case 8 `PLANT_PRJ` aligned value (approved); this file. Commit `test: 14 maint deploy precheck project id format (red)`.
- **Local red:** `bash scripts/tests/web-app-wiring.test.sh` → exit 1, 292 ok / 64 FAIL, all 64 in case 21 (7 shapes × 3 targets × 3 checks + the fixed-line check); cases 1–20 pass, incl. case 8 with the new planted id. Reason (every FAIL): step 0 has no format check, so each malformed id exits 0 with "web-app config present for <target>" and no `::error::` line. Passing as expected on main: valid id exits 0 (3), empty id says "missing" (3).
- **CI red (commit ae7572f, PR #157):** ci run 51738741542, `unit` job 159944549654 → failure, **wrong reason**: `apps/mobile` jest `src/components/queue/QueueScreen.test.tsx` timed out (5000 ms, overlapping `act()` warnings, then a cascade of ~30 cases in that file), so `pnpm -r test` failed and `&& bash scripts/tests/run.sh fast` never ran; `web-app-wiring.test.sh` produced no output in the job (0 `FAIL step 0` lines). This commit touches no mobile file, and main's ci run 51737432881 on 8d4df3d (same base) was green, so it is the known staff-queue timing flake (roadmap 14-B follow-ups). Not re-run (instruction). The handoff commit below starts a fresh ci run; its `unit` job is the red proof for C1 — the verifier reads that run, not 51738741451/51738741542.
- **CI red proof (commit 77a045e):** ci run **51739094759**, `unit` job **159945976306** → failure for the stated reason: mobile, web and domain suites pass, node script tests 293 pass / 0 fail, and the only failing file is `scripts/tests/web-app-wiring.test.sh` (`web-app-wiring: FAILURES`) with exactly the 64 local FAILs, all case 21:
  - `step 0 (<dev|staging|prod>, VERCEL_WEB_APP_PROJECT_ID=<each of 7 malformed shapes>): exits non-zero (rc 0)` — step 0 has no format check, exits 0;
  - `… prints exactly the fixed line "::error::web-app config invalid for <target>: VERCEL_WEB_APP_PROJECT_ID (expected prj_ + letters/digits)"` — no such line yet;
  - `… no value printed, no "present" line` — it prints "web-app config present for <target>";
  - `step 0: the invalid-id ::error:: line is the same for every malformed shape (one per target, 3 in all)` — 0 invalid lines.
  Cases 1–20 (incl. case 8 with the aligned id) pass.
- **State:** C1 red; builder next. C2 not started.
- **Assumptions:** [Certain] the shell suite runs in the `unit` job via `pnpm test:unit` → `scripts/tests/run.sh fast`. [Likely] Vercel project ids are always `prj_` + alphanumerics (the ruling's premise). [Certain] malformed shapes carry the marker `planted21` (except bare `prj_`) instead of the ruling's `x1`, so a printed value is detectable; shapes are the ruling's.
- **Next:** builder adds the two ruled lines to step 0 of `deploy.yml` (after `[ -n "$VERCEL_WEB_APP_PROJECT_ID" ] || missing …`, before the bypass check); nothing else. No testIDs needed.

### Deviations from plan
- C1 (builder): the ruled `|| { echo …; exit 1; }` is split after `{` so the `echo` sits on its own line. As one line it fails existing case 12 (`deploy.yml: no echo/printf/tee of $VERCEL_WEB_APP_PROJECT_ID …`, a line-based grep that sees `echo` and `"$VERCEL_WEB_APP_PROJECT_ID"` on the same line). Same bash, same regex, same fixed message; no test edited.

### Builder — C1, 25 Dec
- **Read:** CLAUDE.md, architecture.md (Environments & deploy, D-71 (h)), this file (ruling C1, tester handoff), `deploy.yml` step 0, `web-app-wiring.test.sh` cases 12 and 21.
- **Produced:** `.github/workflows/deploy.yml` step 0 only: `project_re='^prj_[A-Za-z0-9]+$'` and the regex check with the fixed `::error::web-app config invalid for $TARGET: VERCEL_WEB_APP_PROJECT_ID (expected prj_ + letters/digits)` line + `exit 1`, after the empty check, before the bypass check; bash and `LC_ALL=C` kept. Commit d2806ce `build: 14 maint deploy precheck project id format`.
- **Local:** `bash scripts/tests/web-app-wiring.test.sh` → all checks passed (356 ok, 0 FAIL; case 21 incl. the trailing-newline shape on dev/staging/prod; case 12 passes with the split line). `scripts/tests/run.sh fast` → exit 0 (node 293 pass / 0 fail) after `pnpm install --frozen-lockfile` in the worktree (without it, expo/eslint/qrcode-dependent checks fail for missing modules, unrelated).
- **CI green:** ci run **51747512017** on d2806ce, attempt 1, all 12 jobs success (no mobile flake); android-e2e 51747512020 skipped (no label). No run was in flight on the branch before the push (L-8).
- **State:** C1 built, green; verifier next (red proof 51739094759 / `unit` 159945976306). C2 not started.
- **Assumptions:** [Certain] bash `=~` without REG_NEWLINE anchors `$` at end of string, so a trailing newline fails (proven by case 21). [Certain] the line split is behaviour-identical to the ruling.
- **Next:** verifier checks C1 (script/CI checklist: no value in logs, files ⊆ list, case 12/21 unchanged); then C2 ruling and tests.

### Tester — C2 tests (red), 25 Dec
- **Read:** CLAUDE.md, architecture.md (Environments & deploy, D-71), this file (C1 handoffs), `deploy.yml` "Web (Vercel)" and "Web app (Vercel, prebuilt)", `web-app-wiring.test.sh` cases 12, 18 (R39), 19–21.
- **L-1 sweep (exact-set pins the two new lines could break):** `scripts/tests/**`, `apps/web/e2e/**`, `apps/web/lib/**`, `supabase/tests/**`, `apps/mobile/src/**`. Only hit: case 18's R39 byte-equality of "Web (Vercel)" → the approved aligned edit. Not affected: case 12 (additions-only subsequence passes; its leak grep only matches `$VERCEL_WEB_APP_PROJECT_ID`/`$VERCEL_WEB_APP_BYPASS`, which the new lines do not name, so the ruled one-line shape does **not** collide, unlike C1); case 10 (env only); cases 19–20 (other step); `eas-scan-hook`, `eas-build-sentry`, `regression-wiring` (other steps/lines).
- **Produced:** `scripts/tests/web-app-wiring.test.sh`: header lines + new case 22 (static: each ruled line exactly once and exactly the next non-blank line after its anchor, no pipefail; behaviour with stubbed `npx`/`curl`, `bash -e`, env -i, on dev/staging/prod, `WEB_ALIAS` set: modes `fail` (deploy exits 1, no URL), `failurl` (deploy prints a URL, exits 1 — proves the PIPESTATUS line, not only the URL line), `nourl` (exit 0, no URL), `ok`); case 18 aligned edit (two lines added to the `grep -Fxv` list + comment, check title extended; nothing else). This file: C2 ruling, files, AC → test rows.
- **Local red:** `bash scripts/tests/web-app-wiring.test.sh` → exit 1, 367 ok / 47 FAIL, all 47 in case 22; cases 1–21 pass (incl. case 18 with the aligned exclusion, case 12). Reason (every FAIL): "Web (Vercel)" has neither ruled line, so a failed or URL-less deploy exits 0, writes `Deployed ` (empty URL) to the summary, prints no `::error::`, and on dev/staging calls the v13 lookup + alias POST. Green on arrival (11, by design): `ok` mode exit 0 + `Deployed <url>` on 3 targets (6); prod has no alias path, so prod "no alias API call" (3) and two prod "no planted value in the summary" checks.
- **CI red proof (commit 983b701, PR #157):** ci run **51753065128**, `unit` job **159990318674** → failure for the stated reason: domain 15 files, web 57 files, mobile 1107 tests and node script tests 293 pass / 0 fail; the only failing file is `scripts/tests/web-app-wiring.test.sh` (`web-app-wiring: FAILURES`) with exactly the 47 local FAILs, all case 22:
  - `console step: the line right after … | tee /tmp/vercel.txt is exactly the ruled PIPESTATUS[0] check` / `… right after url=… is exactly the ruled empty-URL check` / `each ruled line appears exactly once` — lines absent;
  - `console step (<dev|staging|prod>, fail|failurl: vercel deploy exits 1 behind the tee): the step fails (rc 0)` — the tee masks the exit status;
  - `… exactly one ::error:: line, "::error::Web deploy: vercel deploy failed"` / `"::error::Web deploy: no deployment URL captured"`, `… prints no value` — no `::error::` printed;
  - `… (deploy exits 0 with no URL): exits 1 (rc 0)` — no URL check;
  - `… no "Deployed " summary line` — an empty `Deployed ` line is written; `… no alias API call` (dev/staging) — v13 lookup + alias POST still run; `… no planted value in the step summary` (dev/staging) — the alias summary names the planted alias;
  - `console step: the ::error:: lines are fixed (two in all …)` — none.
  Cases 1–21 pass (incl. case 18 with the aligned exclusion).
- **State:** C2 red; builder next.
- **Assumptions:** [Certain] the ruled one-line shape does not trip case 12 (no `VERCEL_WEB_APP_*` on the new lines), so the builder adds both lines exactly as ruled, no split. [Certain] case 22 pins each line as the *next* non-blank line after its anchor, so nothing may sit between `… | tee /tmp/vercel.txt` and the PIPESTATUS check (which must also be true for `PIPESTATUS` to be correct). [Likely] `/tmp/vercel.txt` is the step's fixed path; case 22 overwrites it on the runner (harmless, test-only content).
- **Next:** builder adds the two ruled lines to "Web (Vercel)" in `deploy.yml` (10-space indent, right after their anchors); nothing else. No testIDs needed. Verifier reads run 51753065128 / `unit` 159990318674.

### Builder — C2, 25 Dec — Blocked - needs tester
- **Read:** CLAUDE.md, architecture.md (Environments & deploy, D-71), this file (ruling C2, tester C2 handoff), `deploy.yml` "Web (Vercel)", `web-app-wiring.test.sh` case 22.
- **Tried (not committed):** the two ruled lines, exactly as ruled, right after their anchors in "Web (Vercel)". Local `bash scripts/tests/web-app-wiring.test.sh` → 413 ok / 1 FAIL; every other case 22 check (static, fail/failurl/nourl/ok on dev/staging/prod) and cases 1–21 passed.
- **Blocked - needs tester:** case 22's last check (C2-f, l.1084–1085) `test "$(grep -v '^$' <<<"$errs22" | sort -u | tr '\n' '|')" = "$F22_ERR_DEPLOY|$F22_ERR_NOURL|"` can never pass with the ruled messages: `sort -u` orders `::error::Web deploy: no deployment URL captured` before `::error::Web deploy: vercel deploy failed` ("n" < "v", in the default and the C locale alike), so the actual value is `…no deployment URL captured|…vercel deploy failed|`. The expected string must list the two lines in sorted order (NOURL then DEPLOY), or the comparison must be order-independent. Test path; the builder does not edit it. In the red run 51753065128 this check failed because no `::error::` lines existed at all, so the red reason was right, but it would also stay red after a correct build.
- **State:** `deploy.yml` reverted (clean); nothing pushed (a ci run, 51756240862 on 8241f39, was still in progress; L-8). C2 builder fix attempts used: 0.
- **Assumptions:** [Certain] the ordering claim (checked with `sort -u` and `LC_ALL=C sort -u`). [Certain] with the order fixed in the test, the two ruled lines pass all of case 22 locally.
- **Next:** tester fixes the C2-f expected order in case 22 (`test:` commit, re-confirm red); then builder re-applies the two ruled lines.

### Tester — C2 fix to own new check (builder block), 25 Dec
- **Cause:** case 22's fixed-lines check (C2-f) expected `"$F22_ERR_DEPLOY|$F22_ERR_NOURL|"` after `sort -u`, but `…no deployment URL captured` sorts before `…vercel deploy failed` (`n` < `v`), so the check could never pass. My error in a new check, same step; not an existing-test edit.
- **Fix:** expect the sorted order `"$F22_ERR_NOURL|$F22_ERR_DEPLOY|"`; still exactly two distinct lines (no loosening).
- **Local:** `bash scripts/tests/web-app-wiring.test.sh` → exit 1, 367 ok / 47 FAIL, all 47 in case 22, same names and reason as the red of record (the ruled lines are missing from "Web (Vercel)"); cases 1–21 pass. Red of record stays ci run 51753065128 / `unit` 159990318674.
- **Next:** builder resumes C2 (two ruled lines, unchanged).

### Builder — C2, 25 Dec (resumed after df849e4)
- **Read:** this file (tester C2 fix), `deploy.yml` "Web (Vercel)", `web-app-wiring.test.sh` case 22 (C2-f now expects the sorted order).
- **Produced:** `.github/workflows/deploy.yml` "Web (Vercel)" only, two lines exactly as ruled (10-space indent): the `PIPESTATUS[0]` check right after `… | tee /tmp/vercel.txt`, the empty-URL check right after `url=$(grep … /tmp/vercel.txt | head -1)`; no pipefail, nothing else changed (diff +2/−0). Commit 6eafa41 `build: 14 maint console deploy fails closed`.
- **Local:** `bash scripts/tests/web-app-wiring.test.sh` → all checks passed (414 ok, 0 FAIL; case 22 incl. C2-f, case 18 R39, case 12). `scripts/tests/run.sh fast` → exit 0 (node 293 pass / 0 fail).
- **CI green:** ci run **51761916133** on 6eafa41, attempt 1, all 12 jobs success; android-e2e 51761916146 skipped (no label). Pushed only after the df849e4 run 51759188473 had completed (L-8); that run failed `unit` as expected (C2 red, ruled lines not yet present).
- **State:** C2 built, green; verifier next (red proof 51753065128 / `unit` 159990318674). C2 builder fix attempts used: 1 (the earlier block was not an attempt).
- **Assumptions:** [Certain] the ruled lines are byte-identical to the ruling (pinned by case 22's static checks). [Likely] 51759188473's `unit` failure is the expected C2 red (only `unit` and `evidence summary` failed); not re-read in detail.
- **Next:** verifier checks C2 (script/CI checklist: no value in logs, files ⊆ list, case 18 aligned exclusion only, no test weakened); then tick C1/C2 and PR #157 review.
