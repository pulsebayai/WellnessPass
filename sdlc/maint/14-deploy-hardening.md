# Maint 14-deploy-hardening
Branch: `maint/14-deploy-hardening` (from main 8d4df3d) · R1.1 follow-up Track C (roadmap "14-A follow-ups": deploy precheck `prj_` format; console "Web (Vercel)" step fails open like #151 fixed for the web app) · No lock needed (no migration, no architecture.md change).

## Steps (each single: CI workflow change, never batched)
- [ ] C1 — `deploy.yml` step 0 validates the format of `VERCEL_WEB_APP_PROJECT_ID`
- [ ] C2 — console step "Web (Vercel)" fails closed (ruling and tests follow later in this PR; no C2 tests yet)

## Ruling C1 (architect, 25 Dec; owner default (standing instruction 22 Dec 23:09))
In `.github/workflows/deploy.yml` step 0 ("Web-app config precheck"), after the empty check of `VERCEL_WEB_APP_PROJECT_ID`:
```
project_re='^prj_[A-Za-z0-9]+$'
[[ "$VERCEL_WEB_APP_PROJECT_ID" =~ $project_re ]] || { echo "::error::web-app config invalid for $TARGET: VERCEL_WEB_APP_PROJECT_ID (expected prj_ + letters/digits)"; exit 1; }
```
Prints no value. Applies on every target (dev, staging, prod).

**Test first:** new case 21 in `scripts/tests/web-app-wiring.test.sh`.
**Approved aligned edit (existing test):** case 8, `PLANT_PRJ='prj_planted_7f3aZq1'` → `'prj_planted7f3aZq1'` (the inner underscore fails the new rule; the value keeps its `planted` marker, so case 8's no-value checks are unchanged in strength). Listed in the PR body.

## Files that change
- C1: `scripts/tests/web-app-wiring.test.sh` (tester), `.github/workflows/deploy.yml` (builder, step 0 only).

## AC → test map
| AC | Test |
|---|---|
| C1-a malformed id (`prj_`, `prj-…`, `PRJ_…`, no prefix, leading space, inner `_`, trailing newline) → non-zero exit + exactly the fixed `::error::` line, on dev, staging and prod | `web-app-wiring.test.sh` case 21 |
| C1-b no planted value and no "present" line in stdout, stderr, step summary, `$GITHUB_OUTPUT`/`$GITHUB_ENV` | case 21 |
| C1-c valid `prj_` + letters/digits → exit 0 on every target | case 21 (and case 8 with the aligned value) |
| C1-d empty id still reports "missing" (empty check first), never "invalid" | case 21 |
| C1-e the invalid line is fixed (one distinct line per target over all shapes) | case 21 |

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
