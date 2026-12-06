#!/usr/bin/env bash
# Static checks of workflow wiring in .github/workflows/regression.yml (03 A17: nightly timing, cases 1-8) and
# .github/workflows/ci.yml (04 A8: the 04 downs migration test in the db job, cases 9-10); case 11 (04 A9) is
# regression.yml again (member-checkin in the hosted Deno list).
# Plain grep/awk (no YAML library in the repo). A "step" is the block from a `      - ` line (6-space step item) to the
# next one, or to the first less-indented non-blank line. A "job" (ci.yml) is the block from a `  <name>:` line
# (2-space job key) to the next one. regression.yml (03 A17; AC-30, D-43, P-9 as ruled) asserts:
#   1. DEV_DB_URL reaches a step only as `${{ env.TARGET == 'dev' && secrets.DEV_DB_URL || '' }}` (empty off dev);
#      `secrets.DEV_DB_URL` appears nowhere else; never at workflow or job level.
#   2. `node scripts/seed-volume.ts` runs only when DEV_DB_URL is non-empty (`[ -n "$DEV_DB_URL" ]` on the same line
#      or on the line just before it), before the timing run.
#   3. `scripts/tests/volume-timing.test.sh --full` runs, in a step that gets DEV_DB_URL and FIXTURE_PIN, and is not
#      excluded on dev.
#   4. Neither command's step has `|| true`, `|| :`, `|| exit 0`, `set +e` or `continue-on-error: true`.
#   5. Every shell use of $DEV_DB_URL is inside double quotes, and nothing echoes/printfs it.
#   6. The service key never reaches the timing run (no SUPABASE_SERVICE_ROLE_KEY in its step env unless the command
#      is `env -u SUPABASE_SERVICE_ROLE_KEY …`; none at workflow or job level).
#   7. Staging and prod write "N/A (dev only)" to test-results/timing.txt: the line exists, depends on TARGET, and its
#      step is not skipped on prod; the old "N/A until 03-members-wallet" text is gone.
#   8. timing.txt reaches the evidence (AC-30 "result in test-results/timing.txt"; release policy 4: every run uploads
#      its artifacts): an `if: always()` upload-artifact step uploads test-results/, and the summary reads timing.
# ci.yml (04 A8; I-5 as amended 6 Dec, plan Deviation D-2) asserts:
#   9. the db job has exactly one step running `bash supabase/tests/migrations/04_down.test.sh 2>&1 | tee
#      test-results/db-migrations-04.tap; test ${PIPESTATUS[0]} -eq 0`, after the 03 downs step, with no failure
#      swallowing; exactly one step runs 04_down.test.sh in the whole workflow.
#  10. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-04.tap to
#      junit-db-migrations-04.xml.
# regression.yml (04 A9; spec Test strategy §7) asserts:
#  11. the hosted Deno functions step (the one running console-admin.test.ts) also runs
#      supabase/tests/functions/member-checkin.test.ts, is not skipped on dev, gets the service key, swallows nothing.
# Never reads or prints a secret value (the workflow holds only `${{ secrets.* }}` expressions).
set -uo pipefail
export LC_ALL=C
WF="$(cd "$(dirname "$0")/../.." && pwd)/.github/workflows/regression.yml"
CI="$(cd "$(dirname "$0")/../.." && pwd)/.github/workflows/ci.yml"
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }
check() { # label, command…
  local label="$1"; shift
  if "$@"; then ok "$label"; else bad "$label"; fi
}

[ -f "$WF" ] || { echo "FAIL regression.yml not found"; echo "regression-wiring: FAILURES"; exit 1; }

# Prints the step blocks (separated by a line "\x1e") whose text matches the ERE $1, in file $2 (default: $WF).
steps_matching() {
  PAT="$1" awk '
    BEGIN { pat = ENVIRON["PAT"] }
    function flush() { if (inb && blk ~ pat) { printf "%s\036\n", blk } blk = ""; inb = 0 }
    /^      - / { flush(); inb = 1; blk = $0 "\n"; next }
    inb && /^[^ ]/ { flush(); next }
    inb && /^ {0,5}[^ ]/ { flush(); next }
    inb { blk = blk $0 "\n" }
    END { flush() }
  ' "${2:-$WF}"
}
count_steps() { steps_matching "$1" "${2:-$WF}" | grep -c $'\036' || true; }

SEED_RE='node[[:space:]]+scripts/seed-volume\.ts'
TIMING_RE='scripts/tests/volume-timing\.test\.sh[[:space:]]+--full'
GATED_RE="DEV_DB_URL:[[:space:]]*\\\$\\{\\{[[:space:]]*env\\.TARGET[[:space:]]*==[[:space:]]*'dev'[[:space:]]*&&[[:space:]]*secrets\\.DEV_DB_URL[[:space:]]*\\|\\|[[:space:]]*''[[:space:]]*\\}\\}[[:space:]]*$"
LOOSE_RE='(\|\|[[:space:]]*(true|:|exit[[:space:]]+0)([[:space:];]|$))|(set[[:space:]]+\+e)|(continue-on-error:[[:space:]]*true)'

seed_step="$(steps_matching "$SEED_RE")"
timing_step="$(steps_matching "$TIMING_RE")"

echo "# 3. volume-timing.test.sh --full runs"
check 'exactly one step runs scripts/tests/volume-timing.test.sh --full' test "$(count_steps "$TIMING_RE")" = 1
check 'the timing step gets DEV_DB_URL (dev-gated) and FIXTURE_PIN' \
  bash -c 'grep -Eq "$1" <<<"$2" && grep -Eq "^[[:space:]]+FIXTURE_PIN:" <<<"$2"' _ "$GATED_RE" "$timing_step"
check 'the timing step is not excluded on dev' \
  bash -c '[ -n "$1" ] && ! grep -Eq "^ +if:.*TARGET *(!= *.dev.|== *.(staging|prod).)" <<<"$1"' _ "$timing_step"

echo "# 1. DEV_DB_URL comes from secrets.DEV_DB_URL only on dev, empty otherwise"
n_secret="$(grep -c 'secrets\.DEV_DB_URL' "$WF" || true)"
n_gated="$(grep -Ec "$GATED_RE" "$WF" || true)"
check 'secrets.DEV_DB_URL is used, and only in TARGET == dev gated env lines' \
  test "$n_secret" -ge 1 -a "$n_secret" = "$n_gated"
check 'every DEV_DB_URL env entry is the dev-gated expression' \
  test "$(grep -Ec '^[[:space:]]+DEV_DB_URL:' "$WF" || true)" = "$n_gated"
check 'no DEV_DB_URL at workflow or job level env' bash -c '! grep -Eq "^ {2}(  )?DEV_DB_URL:" "$1"' _ "$WF"

echo "# 2. seed-volume.ts runs only when DEV_DB_URL is non-empty, before the timing run"
check 'exactly one step runs node scripts/seed-volume.ts' test "$(count_steps "$SEED_RE")" = 1
check 'seed-volume.ts is guarded by [ -n "$DEV_DB_URL" ] (same line or the line before)' bash -c '
  RE="$1" awk '"'"'
    BEGIN { re = ENVIRON["RE"] }
    { line[NR] = $0 }
    $0 ~ re { found++; cur = $0; prev = line[NR-1];
      g = "\\[\\[? +-n +\"\\$(DEV_DB_URL|\\{DEV_DB_URL\\})\" +\\]\\]?"
      if (cur ~ g || prev ~ g) okc++ }
    END { exit !(found >= 1 && okc == found) }
  '"'"' "$2"' _ "$SEED_RE" "$WF"
check 'the seed step gets DEV_DB_URL only through the dev-gated expression' \
  bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$GATED_RE" "$seed_step"
seed_line="$(grep -En "$SEED_RE" "$WF" | head -n 1 | cut -d: -f1)"
timing_line="$(grep -En "$TIMING_RE" "$WF" | head -n 1 | cut -d: -f1)"
check 'seed-volume.ts comes before volume-timing.test.sh --full' test "${seed_line:-0}" -gt 0 -a "${timing_line:-0}" -gt "${seed_line:-0}"

echo "# 4. no failure swallowing around the seed or the timing run"
check 'seed step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
  bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$seed_step"
check 'timing step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
  bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$timing_step"

echo "# 5. \$DEV_DB_URL always quoted, never printed"
check 'regression.yml uses $DEV_DB_URL in a shell line' grep -Eq '\$(DEV_DB_URL|\{DEV_DB_URL\})' "$WF"
check 'every $DEV_DB_URL / ${DEV_DB_URL} is inside double quotes' bash -c '
  ! sed -E "s/\"[^\"]*\"//g" "$1" | grep -Eq "\\\$(DEV_DB_URL|\\{DEV_DB_URL\\})"' _ "$WF"
check 'no echo/printf/tee line prints $DEV_DB_URL' \
  bash -c '! grep -E "(echo|printf|tee)" "$1" | grep -Eq "\\\$(DEV_DB_URL|\\{DEV_DB_URL\\})"' _ "$WF"

echo "# 6. the service key never reaches the timing run"
check 'timing step env has no SUPABASE_SERVICE_ROLE_KEY (or the command strips it with env -u)' bash -c '
  [ -n "$1" ] || exit 1
  grep -Eq "^[[:space:]]+SUPABASE_SERVICE_ROLE_KEY:" <<<"$1" || exit 0
  grep -E "volume-timing\.test\.sh[[:space:]]+--full" <<<"$1" | grep -Eq "env[[:space:]]+-u[[:space:]]+SUPABASE_SERVICE_ROLE_KEY[[:space:]]"' _ "$timing_step"
check 'no SUPABASE_SERVICE_ROLE_KEY at workflow or job level env' \
  bash -c '! grep -Eq "^ {2}(  )?SUPABASE_SERVICE_ROLE_KEY:" "$1"' _ "$WF"

echo "# 7. staging and prod write N/A (dev only)"
na_step="$(steps_matching 'N/A \(dev only\)')"
check 'a line writes "N/A (dev only)" to test-results/timing.txt' \
  grep -Eq 'N/A \(dev only\).*(tee|>>?)[[:space:]]*(-a[[:space:]]+)?test-results/timing\.txt' "$WF"
check 'the N/A (dev only) write depends on TARGET (step if: or a shell test)' \
  bash -c '[ -n "$1" ] && grep -Eq "TARGET" <<<"$1"' _ "$na_step"
check 'the N/A (dev only) step is not skipped on prod' \
  bash -c '[ -n "$1" ] && ! grep -Eq "^ +if:.*TARGET *!= *.prod." <<<"$1"' _ "$na_step"
check 'the old "N/A until 03-members-wallet" placeholder is gone' bash -c '! grep -q "N/A until 03-members-wallet" "$1"' _ "$WF"

echo "# 8. timing.txt reaches the evidence artifacts"
check 'an if: always() upload-artifact step uploads test-results/' bash -c '
  awk '"'"'
    function flush() { if (blk ~ /uses: actions\/upload-artifact/ && blk ~ /if: always\(\)/ && blk ~ /path: test-results\/?[ ,}]/) hit = 1; blk = "" }
    /^      - / { flush() } { blk = blk $0 "\n" } END { flush(); exit !hit }
  '"'"' "$1"' _ "$WF"
check 'the evidence summary includes timing.txt' grep -Eq 'for f in [^;]*timing[^;]*; do .*test-results/\$f\.txt' "$WF"

# ci.yml ---------------------------------------------------------------------------------------------------------
echo "# 9. ci.yml db job runs the 04 downs migration test (04 A8)"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  # The db job only (from "  db:" to the next 2-space job key), written to a temp file for steps_matching.
  DBJOB="$(mktemp)"; trap 'rm -f "$DBJOB"' EXIT
  awk '/^  [A-Za-z0-9_-]+:[[:space:]]*$/ { injob = ($0 ~ /^  db:[[:space:]]*$/) } injob' "$CI" > "$DBJOB"
  DOWN04_RE='bash[[:space:]]+supabase/tests/migrations/04_down\.test\.sh'
  DOWN03_RE='bash[[:space:]]+supabase/tests/migrations/03_down\.test\.sh'
  PIPE04_RE='bash[[:space:]]+supabase/tests/migrations/04_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-04\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  down04_step="$(steps_matching "$DOWN04_RE" "$DBJOB")"
  check 'ci.yml has a 04 downs step: exactly one db-job step runs bash supabase/tests/migrations/04_down.test.sh' \
    test "$(count_steps "$DOWN04_RE" "$DBJOB")" = 1
  check 'ci.yml: no step outside the db job runs 04_down.test.sh (exactly one in the workflow)' \
    test "$(count_steps "$DOWN04_RE" "$CI")" = 1
  check 'ci.yml 04 downs step tees into test-results/db-migrations-04.tap and checks ${PIPESTATUS[0]}' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE04_RE" "$down04_step"
  check 'ci.yml 04 downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
    bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down04_step"
  check 'ci.yml 04 downs step is not skipped by an if: (runs whenever the 03 downs step passed)' \
    bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down04_step"
  down03_line="$(grep -En "$DOWN03_RE" "$DBJOB" | head -n 1 | cut -d: -f1)"
  down04_line="$(grep -En "$DOWN04_RE" "$DBJOB" | head -n 1 | cut -d: -f1)"
  check 'ci.yml 04 downs step comes after the 03 downs step in the db job' \
    test "${down03_line:-0}" -gt 0 -a "${down04_line:-0}" -gt "${down03_line:-0}"

  echo "# 10. ci.yml db job converts the 04 downs TAP to JUnit"
  JUNIT04_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-04\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-04\.xml'
  junit_step="$(steps_matching 'tap-junit' "$DBJOB")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-04.tap -> junit-db-migrations-04.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT04_RE" "$junit_step"
  check 'ci.yml the TAP to JUnit step with the 04 line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT04_RE" "$junit_step"
fi

# regression.yml (04 A9) ----------------------------------------------------------------------------------------
echo "# 11. 04 A9: member-checkin.test.ts joins the hosted Deno list (spec Test strategy §7; AC-12 sign-out case on hosted)"
deno_step="$(steps_matching 'deno[[:space:]]+test.*supabase/tests/functions/console-admin\.test\.ts')"
check 'the hosted Deno functions step (the one running console-admin.test.ts) lists supabase/tests/functions/member-checkin.test.ts' \
  bash -c '[ -n "$1" ] && grep -Eq "deno[[:space:]]+test[^#]*[[:space:]]supabase/tests/functions/member-checkin\.test\.ts([[:space:]]|$)" <<<"$1"' _ "$deno_step"
check 'that step is not skipped on dev and gets the service key' \
  bash -c '[ -n "$1" ] && ! grep -Eq "^ +if:.*TARGET *(!= *.dev.|== *.(staging|prod).)" <<<"$1" && grep -Eq "^[[:space:]]+SUPABASE_SERVICE_ROLE_KEY:" <<<"$1"' _ "$deno_step"
check 'that step has no || true, || :, || exit 0, set +e or continue-on-error: true' \
  bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$deno_step"

if [ "$fail" = 0 ]; then echo "regression-wiring: all cases pass"; else echo "regression-wiring: FAILURES"; fi
exit "$fail"
