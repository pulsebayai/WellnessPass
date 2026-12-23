#!/usr/bin/env bash
# Static checks of workflow wiring in .github/workflows/regression.yml (03 A17: nightly timing, cases 1-8) and
# .github/workflows/ci.yml (04 A8: the 04 downs migration test in the db job, cases 9-10); case 11 (04 A9) is
# regression.yml again (member-checkin in the hosted Deno list); case 12 (05 A12) is ci.yml + android-e2e.yml + regression.yml
# (wp-* cron switch-off right after every `supabase start`, none on the hosted suite); cases 13-14 (05 A14) are ci.yml
# again (the 05 downs migration test in the db job, as cases 9-10 for 04); cases 15-16 (05 A15) are regression.yml
# (queue-action.test.ts in the hosted Deno list) and deploy.yml (queue-action deployed with --no-verify-jwt).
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

# ci.yml + android-e2e.yml + regression.yml (05 A12; spec M3 note, Test strategy §3; plan P-8, architect N-7) ------
# 12. Every job in ci.yml and android-e2e.yml that runs `supabase start` has exactly one step that switches off the
#     `wp-*` pg_cron jobs, as the step right after the start step (so before any test step). That step:
#     - runs one psql against postgresql://postgres:postgres@127.0.0.1:54322/postgres only (config.jsonc db.port;
#       the local stack's well-known default credentials, not a secret), with -v ON_ERROR_STOP=1;
#     - is guarded by to_regclass('cron.job') (valid before M3 creates the extension) and runs
#       cron.alter_job(jobid, active := false) from cron.job where jobname like 'wp-%';
#     - holds no ${{ }} expression, no secrets., no env: block, no other URL/host, no if:, swallows no failure.
#     regression.yml's hosted `suite` job has no such step (hosted jobs stay active); its `android` job reuses
#     android-e2e.yml and so inherits the step (N-7).
#     Contract change #22 (05 A21b, owner 10 Dec; spec M3 "CI determinism" amendment, reviewer N-5): ci.yml job `db`
#     only: the first switch-off step is still the step right after `supabase start`, every step that runs
#     `supabase/tests/migrations/*.test.sh` is immediately followed by a switch-off step, and there is no other one
#     (count = 1 + migration-test steps = 6, the 5 being 02_app_role, 03_down, 04_down, 05_down, 06_down; 06 change #6,
#     owner ruling R-1, 11 Dec: 06_down added, 4 -> 5 and 5 -> 6; 07 spec §9 #11, owner ruling A-9, 12 Dec 11:32:
#     07_down added, 5 -> 6 migration-test steps and 6 -> 7 switch-offs; 07-B spec §9 #14, owner ruling B-1/B-3 (a),
#     15 Dec 14:56: 07b_down added, 6 -> 7 migration-test steps and 7 -> 8 switch-offs;
#     08-B spec §9 #2, owner ruling Q-P1 (a), 16 Dec: 08b_down added, 7 -> 8 migration-test steps and 8 -> 9 switch-offs;
#     09 plan S3, owner OK Q-P1, 22 Dec 12:18: 09_down added, 8 -> 9 migration-test steps and 9 -> 10 switch-offs;
#     10 plan S4, owner OK Q-P1, 22 Dec 23:02: 10_down added, 9 -> 10 migration-test steps and 10 -> 11 switch-offs;
#     12 plan S8, owner-approved spec item 8, 23 Dec: 12_down added, 10 -> 11 migration-test steps and 11 -> 12 switch-offs;
#     11 plan A7 (E-10, R-9), owner OK Q-P1, 22 Dec 23:02: 11_down added, 11 -> 12 migration-test steps and 12 -> 13
#     switch-offs, on top of 12's 12_down (R-9));
#     every switch-off step passes all per-step checks above. Every other job keeps exactly one.
echo "# 12. 05 A12: every ephemeral stack switches off the wp-* cron jobs right after supabase start (A21b #22: db again after each migration test)"
AE="$(cd "$(dirname "$0")/../.." && pwd)/.github/workflows/android-e2e.yml"
CRON_URL='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
CRON_STEP_RE='cron\.(alter_job|unschedule|job)|jobname[[:space:]]+like'
# Prints the job named $2 (2-space key "  <name>:" to the next 2-space key) of file $1.
job_of() { NAME="$2" awk '/^  [A-Za-z0-9_-]+:[[:space:]]*$/ { injob = ($0 == "  " ENVIRON["NAME"] ":") } injob' "$1"; }
# Lists the 2-space job keys under `jobs:` of file $1 whose job text runs `supabase start`.
jobs_with_start() {
  awk '
    /^jobs:[[:space:]]*$/ { injobs = 1; next }
    /^[^ #]/ { injobs = 0 }
    injobs && /^  [A-Za-z0-9_-]+:[[:space:]]*$/ { name = $1; sub(/:$/, "", name); next }
    injobs && name != "" && /supabase[[:space:]]+start/ { seen[name] = 1 }
    END { for (n in seen) print n }
  ' "$1" | sort
}
# Prints every step block of the text on stdin, in order, each followed by "\036".
all_steps() {
  awk '
    function flush() { if (inb) printf "%s\036", blk; blk = ""; inb = 0 }
    /^      - / { flush(); inb = 1; blk = $0 "\n"; next }
    inb && /^ {0,5}[^ ]/ { flush(); next }
    inb { blk = blk $0 "\n" }
    END { flush() }
  '
}
MIGTEST_RE='supabase/tests/migrations/[^[:space:]]*\.test\.sh'
# Prints the `name:` of a step block ($1), or "(unnamed)".
step_name() {
  local n
  n="$(grep -Em1 '^ *(- )?name:' <<<"$1" | sed -E 's/^ *(- )? *name:[[:space:]]*//')"
  echo "${n:-(unnamed)}"
}
cron_job_check() { # file label, file, job
  local fl="$1" f="$2" j="$3" jt steps=() i k start_i=-1 n_start=0 n_cron=0 first_cron=-1 s cron_is=() mig_is=() lbl
  jt="$(job_of "$f" "$j")"
  mapfile -d $'\036' -t steps < <(all_steps <<<"$jt")
  for i in "${!steps[@]}"; do
    if grep -Eq 'supabase[[:space:]]+start' <<<"${steps[$i]}"; then n_start=$((n_start + 1)); start_i=$i; fi
    if grep -Eq "$CRON_STEP_RE" <<<"${steps[$i]}"; then
      n_cron=$((n_cron + 1)); cron_is+=("$i"); [ "$first_cron" = -1 ] && first_cron=$i
    fi
    if grep -Eq "$MIGTEST_RE" <<<"${steps[$i]}"; then mig_is+=("$i"); fi
  done
  if [ "$n_cron" = 0 ]; then bad "regression-wiring: $fl job $j has no cron switch-off step"; return; fi
  if [ "$fl" = ci.yml ] && [ "$j" = db ]; then
    # Contract change #22 (05 A21b): db re-disables wp-* cron after each migration-test step.
    check "$fl job $j: has the 12 migration-test steps 02_app_role, 03_down, 04_down, 05_down, 06_down, 07_down, 07b_down, 08b_down, 09_down, 10_down, 12_down, 11_down (the #22 check is not vacuous)" \
      bash -c 'for m in 02_app_role 03_down 04_down 05_down 06_down 07_down 07b_down 08b_down 09_down 10_down 12_down 11_down; do grep -Eq "supabase/tests/migrations/${m}\.test\.sh" <<<"$1" || exit 1; done
        test "$2" = 12' _ "$jt" "${#mig_is[@]}"
    check "$fl job $j: exactly one step starts the stack and 1 + migration-test steps (= 13) switch off cron jobs (#22)" \
      test "$n_start" = 1 -a "$n_cron" = "$((1 + ${#mig_is[@]}))" -a "$n_cron" = 13
    check "$fl job $j: the first cron switch-off step is the step right after supabase start (before any test step)" \
      test "$start_i" -ge 0 -a "$first_cron" = "$((start_i + 1))"
    for i in "${mig_is[@]}"; do
      k=$((i + 1))
      if [ "$k" -lt "${#steps[@]}" ] && grep -Eq "$CRON_STEP_RE" <<<"${steps[$k]}"; then
        ok "$fl job $j: migration-test step $(step_name "${steps[$i]}") is followed by a cron switch-off step"
      else
        bad "regression-wiring: $fl job $j: migration-test step $(step_name "${steps[$i]}") not followed by a cron switch-off step"
      fi
    done
  else
    check "$fl job $j: exactly one step starts the stack and exactly one switches off cron jobs" \
      test "$n_start" = 1 -a "$n_cron" = 1
    check "$fl job $j: the cron switch-off step is the step right after supabase start (before any test step)" \
      test "$start_i" -ge 0 -a "$first_cron" = "$((start_i + 1))"
  fi
  for i in "${cron_is[@]}"; do
    s="${steps[$i]}"
    if [ "${#cron_is[@]}" = 1 ]; then lbl="$fl job $j: cron step"; else lbl="$fl job $j: cron step $(step_name "$s") (step $i)"; fi
    cron_step_checks "$lbl" "$s"
  done
}
cron_step_checks() { # label prefix, step text
  local lbl="$1" s="$2"
  check "$lbl runs one psql against $CRON_URL with -v ON_ERROR_STOP=1" bash -c '
    s="$1"; url="$2"
    [ "$(grep -o "psql" <<<"$s" | wc -l)" = 1 ] || exit 1
    grep -Fq "psql \"$url\" -v ON_ERROR_STOP=1 " <<<"$s"' _ "$s" "$CRON_URL"
  check "$lbl targets 127.0.0.1:54322 only (no other URL or host, no -h/--host, no localhost)" bash -c '
    s="$1"; url="$2"
    others="$(grep -Eo "[A-Za-z][A-Za-z0-9+.-]*://[^\" ]*" <<<"$s" | grep -Fvx "$url" || true)"
    [ -z "$others" ] || exit 1
    ! grep -Eq "(^|[[:space:]])(-h|--host)([[:space:]=]|$)|localhost|supabase\.co|pooler|host=" <<<"$s"' _ "$s" "$CRON_URL"
  check "$lbl holds no secret (no \${{ }}, secrets., env: block, PGPASSWORD, DB_URL variable)" bash -c '
    ! grep -Eq "\\\$\\{\\{|secrets\.|^[[:space:]]+env:|PGPASSWORD|DB_URL|SERVICE_ROLE" <<<"$1"' _ "$s"
  check "$lbl is guarded by to_regclass('cron.job') and disables jobname like 'wp-%' via cron.alter_job" bash -c '
    s="$1"
    grep -Fq "if to_regclass('"'"'cron.job'"'"') is not null then" <<<"$s" &&
    grep -Fq "perform cron.alter_job(jobid, active := false) from cron.job where jobname like '"'"'wp-%'"'"'" <<<"$s"' _ "$s"
  check "$lbl has no if:, || true, || :, || exit 0, set +e or continue-on-error: true" bash -c '
    ! grep -Eq "^ +(- )?if:" <<<"$2" && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$s"
}
for pair in "ci.yml:$CI" "android-e2e.yml:$AE"; do
  fl="${pair%%:*}"; f="${pair#*:}"
  if [ ! -f "$f" ]; then bad "$fl found"; continue; fi
  js="$(jobs_with_start "$f")"
  if [ "$fl" = ci.yml ]; then
    check 'ci.yml: jobs db, functions and web-e2e run supabase start (the cron check is not vacuous)' \
      bash -c 'for j in db functions web-e2e; do grep -qx "$j" <<<"$1" || exit 1; done' _ "$js"
  else
    check 'android-e2e.yml: job maestro runs supabase start (the cron check is not vacuous)' grep -qx maestro <<<"$js"
  fi
  for j in $js; do cron_job_check "$fl" "$f" "$j"; done
done
check 'regression.yml hosted suite job has no cron switch-off step (hosted wp-* jobs stay active)' bash -c '
  [ -n "$2" ] && ! grep -Eq "$1|127\.0\.0\.1:54322" <<<"$2"' _ "$CRON_STEP_RE" "$(job_of "$WF" suite)"
check 'regression.yml hosted suite job does not run supabase start' \
  bash -c '[ -n "$1" ] && ! grep -Eq "supabase[[:space:]]+start" <<<"$1"' _ "$(job_of "$WF" suite)"
check 'regression.yml android job reuses ./.github/workflows/android-e2e.yml (inherits the cron step)' \
  bash -c 'grep -Eq "^    uses: \./\.github/workflows/android-e2e\.yml[[:space:]]*$" <<<"$1"' _ "$(job_of "$WF" android)"

# ci.yml (05 A14; spec "Down scripts", plan A14, Deviation D-1) ----------------------------------------------------
# 13. the db job has exactly one step named "Migration test 05 downs" and exactly one step (in the whole workflow)
#     running `bash supabase/tests/migrations/05_down.test.sh 2>&1 | tee test-results/db-migrations-05.tap;
#     test ${PIPESTATUS[0]} -eq 0`; they are the same step, after the 04 downs step, not skipped by an if:, with no
#     failure swallowing.
# 14. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-05.tap to
#     junit-db-migrations-05.xml.
echo "# 13. 05 A14: ci.yml db job runs the 05 downs migration test"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  DBJOB5="$(mktemp)"; trap 'rm -f "$DBJOB5" "${DBJOB:-}"' EXIT
  job_of "$CI" db > "$DBJOB5"
  DOWN05_RE='bash[[:space:]]+supabase/tests/migrations/05_down\.test\.sh'
  PIPE05_RE='bash[[:space:]]+supabase/tests/migrations/05_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-05\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  n_named05="$(grep -Ec '^ +(- )?name:[[:space:]]+Migration test 05 downs[[:space:]]*$' "$DBJOB5" || true)"
  if [ "$n_named05" = 0 ]; then
    bad 'regression-wiring: ci.yml db job has no "Migration test 05 downs" step'
  else
    down05_step="$(steps_matching "$DOWN05_RE" "$DBJOB5")"
    check 'ci.yml db job: exactly one step named "Migration test 05 downs"' test "$n_named05" = 1
    check 'ci.yml has a 05 downs step: exactly one db-job step runs bash supabase/tests/migrations/05_down.test.sh' \
      test "$(count_steps "$DOWN05_RE" "$DBJOB5")" = 1
    check 'ci.yml: no step outside the db job runs 05_down.test.sh (exactly one in the workflow)' \
      test "$(count_steps "$DOWN05_RE" "$CI")" = 1
    check 'ci.yml the step running 05_down.test.sh is the one named "Migration test 05 downs"' \
      bash -c '[ -n "$1" ] && grep -Eq "^ +(- )?name:[[:space:]]+Migration test 05 downs[[:space:]]*$" <<<"$1"' _ "$down05_step"
    check 'ci.yml 05 downs step tees into test-results/db-migrations-05.tap and checks ${PIPESTATUS[0]}' \
      bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE05_RE" "$down05_step"
    check 'ci.yml 05 downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
      bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down05_step"
    check 'ci.yml 05 downs step is not skipped by an if: (runs whenever the 04 downs step passed)' \
      bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down05_step"
    d04_line="$(grep -En 'bash[[:space:]]+supabase/tests/migrations/04_down\.test\.sh' "$DBJOB5" | head -n 1 | cut -d: -f1)"
    d05_line="$(grep -En "$DOWN05_RE" "$DBJOB5" | head -n 1 | cut -d: -f1)"
    check 'ci.yml 05 downs step comes after the 04 downs step in the db job' \
      test "${d04_line:-0}" -gt 0 -a "${d05_line:-0}" -gt "${d04_line:-0}"
  fi

  echo "# 14. 05 A14: ci.yml db job converts the 05 downs TAP to JUnit"
  JUNIT05_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-05\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-05\.xml'
  junit5_step="$(steps_matching 'tap-junit' "$DBJOB5")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-05.tap -> junit-db-migrations-05.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT05_RE" "$junit5_step"
  check 'ci.yml the TAP to JUnit step with the 05 line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT05_RE" "$junit5_step"
fi

# regression.yml + deploy.yml (05 A15; plan A15, #16 regression-wiring; spec "Existing code affected") ---------------
# 15. the hosted Deno functions step (the one running console-admin.test.ts) also runs
#     supabase/tests/functions/queue-action.test.ts (as case 11 for member-checkin): not skipped on dev, gets the
#     service key, swallows nothing.
# 16. deploy.yml deploys queue-action with --no-verify-jwt (verify_jwt:false; the function verifies the JWT itself),
#     with --remote="$PROJECT_REF" --yes like the other functions, in the same step as member-checkin and after it;
#     exactly one queue-action deploy line in the workflow; that step swallows no failure.
echo "# 15. 05 A15: queue-action.test.ts joins the hosted Deno list"
deno_step15="$(steps_matching 'deno[[:space:]]+test.*supabase/tests/functions/console-admin\.test\.ts')"
check 'the hosted Deno functions step (the one running console-admin.test.ts) lists supabase/tests/functions/queue-action.test.ts' \
  bash -c '[ -n "$1" ] && grep -Eq "deno[[:space:]]+test[^#]*[[:space:]]supabase/tests/functions/queue-action\.test\.ts([[:space:]]|$)" <<<"$1"' _ "$deno_step15"
check 'that step is not skipped on dev, gets the service key and has no || true, || :, || exit 0, set +e or continue-on-error: true' \
  bash -c '[ -n "$2" ] && ! grep -Eq "^ +if:.*TARGET *(!= *.dev.|== *.(staging|prod).)" <<<"$2" && grep -Eq "^[[:space:]]+SUPABASE_SERVICE_ROLE_KEY:" <<<"$2" && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$deno_step15"

echo "# 16. 05 A15: deploy.yml deploys queue-action with --no-verify-jwt"
DEPLOY="$(cd "$(dirname "$0")/../.." && pwd)/.github/workflows/deploy.yml"
if [ ! -f "$DEPLOY" ]; then
  bad 'deploy.yml found'
else
  QA_DEPLOY_RE='supabase[[:space:]]+functions[[:space:]]+deploy[[:space:]]+queue-action([[:space:]]|$)'
  QA_LINE_RE='^[[:space:]]*supabase[[:space:]]+functions[[:space:]]+deploy[[:space:]]+queue-action[[:space:]]+--remote="\$PROJECT_REF"[[:space:]]+--no-verify-jwt[[:space:]]+--yes[[:space:]]*$'
  qa_n="$(grep -Ec "$QA_DEPLOY_RE" "$DEPLOY" || true)"
  check 'deploy.yml has exactly one line deploying queue-action' test "$qa_n" = 1
  check 'that line is: supabase functions deploy queue-action --remote="$PROJECT_REF" --no-verify-jwt --yes' \
    grep -Eq "$QA_LINE_RE" "$DEPLOY"
  qa_step="$(steps_matching "$QA_DEPLOY_RE" "$DEPLOY")"
  check 'queue-action is deployed in the same step as member-checkin, after it' bash -c '
    s="$1"; [ -n "$s" ] || exit 1
    m="$(grep -En "functions[[:space:]]+deploy[[:space:]]+member-checkin([[:space:]]|$)" <<<"$s" | head -n 1 | cut -d: -f1)"
    q="$(grep -En "functions[[:space:]]+deploy[[:space:]]+queue-action([[:space:]]|$)" <<<"$s" | head -n 1 | cut -d: -f1)"
    [ -n "$m" ] && [ -n "$q" ] && [ "$q" -gt "$m" ]' _ "$qa_step"
  check 'that deploy step has no || true, || :, || exit 0, set +e or continue-on-error: true' \
    bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$qa_step"
fi

# ci.yml + package.json + scripts/tests/run.sh (05 A19b; Owner decision 10, plan Deviation D-12; architecture.md
# release policy 1: seed-volume-guard.test.ts leaves the unit job for a 2-shard matrix job, every test still runs):
# 17. ci.yml unit job: exactly one step runs `pnpm test:unit`; no unit step runs bare `pnpm test` (followed by end,
#     space, `&` or `;`) or `run.sh volume`.
# 18. ci.yml job `scripts-volume`: `needs: changes`, `if: needs.changes.outputs.code == 'true'`, matrix
#     `shard: [1, 2]`, `fail-fast: false`, `pnpm install --frozen-lockfile` before exactly one step running
#     `bash scripts/tests/run.sh volume ${{ matrix.shard }}` (after `mkdir -p test-results`), an `if: always()`
#     upload of test-results/ named `results-scripts-volume-${{ matrix.shard }}`; no continue-on-error, `|| true`
#     or `secrets.` in the job.
# 19. summary `needs` contains scripts-volume and unit; summary `if` unchanged
#     (`always() && needs.changes.outputs.code == 'true'`).
# 20. package.json: scripts.test = `pnpm -r --if-present test && bash scripts/tests/run.sh` exactly;
#     scripts["test:unit"] = `pnpm -r --if-present test && bash scripts/tests/run.sh fast` exactly.
# 21. run.sh (guard, green on arrival): VOLUME_SHARD_RE assigned once; shard 1 passes it to --test-name-pattern and
#     shard 2 to --test-skip-pattern (same variable); fast mode excludes exactly seed-volume-guard.test.ts; JUnit
#     destinations junit-scripts.xml and junit-scripts-volume-$shard; a 0-test shard fails; a bad mode or shard exits
#     2; each shard is non-empty on the current file (>= 1 top-level test name matches VOLUME_SHARD_RE, >= 1 does not).
echo "# 17. 05 A19b: ci.yml unit job runs pnpm test:unit"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  unit_job="$(job_of "$CI" unit)"
  UNIT_RE='pnpm[[:space:]]+test:unit([[:space:];&]|$)'
  BARE_RE='pnpm[[:space:]]+test([[:space:];&]|$)'
  VOLRUN_RE='run\.sh[[:space:]]+volume'
  mapfile -d $'\036' -t unit_steps < <(all_steps <<<"$unit_job")
  n_unit=0; n_bare=0; n_vol=0
  for s in "${unit_steps[@]}"; do
    grep -Eq "$UNIT_RE" <<<"$s" && n_unit=$((n_unit + 1))
    grep -Eq "$BARE_RE" <<<"$s" && n_bare=$((n_bare + 1))
    grep -Eq "$VOLRUN_RE" <<<"$s" && n_vol=$((n_vol + 1))
  done
  if [ -z "$unit_job" ]; then
    bad 'ci.yml has a unit job'
  elif [ "$n_unit" = 0 ]; then
    bad 'regression-wiring: ci.yml unit job: no step runs pnpm test:unit'
  else
    check 'ci.yml unit job: exactly one step runs pnpm test:unit' test "$n_unit" = 1
    check 'ci.yml unit job: no step runs bare pnpm test (the whole suite incl. the volume file)' test "$n_bare" = 0
    check 'ci.yml unit job: no step runs run.sh volume' test "$n_vol" = 0
  fi

  echo "# 18. 05 A19b: ci.yml job scripts-volume (2 shards)"
  sv_job="$(job_of "$CI" scripts-volume)"
  if [ -z "$sv_job" ]; then
    bad 'regression-wiring: ci.yml has no scripts-volume job'
  else
    VRUN_RE='bash[[:space:]]+scripts/tests/run\.sh[[:space:]]+volume[[:space:]]+\$\{\{[[:space:]]*matrix\.shard[[:space:]]*\}\}'
    INSTALL_RE='pnpm[[:space:]]+install[[:space:]]+--frozen-lockfile'
    check 'scripts-volume: needs: changes' grep -Eq '^    needs:[[:space:]]*changes[[:space:]]*$' <<<"$sv_job"
    check "scripts-volume: if: needs.changes.outputs.code == 'true'" \
      grep -Eq "^    if:[[:space:]]*needs\.changes\.outputs\.code[[:space:]]*==[[:space:]]*'true'[[:space:]]*$" <<<"$sv_job"
    check 'scripts-volume: matrix shard: [1, 2]' grep -Eq '^ +shard:[[:space:]]*\[[[:space:]]*1[[:space:]]*,[[:space:]]*2[[:space:]]*\][[:space:]]*$' <<<"$sv_job"
    check 'scripts-volume: fail-fast: false' grep -Eq '^ +fail-fast:[[:space:]]*false[[:space:]]*$' <<<"$sv_job"
    mapfile -d $'\036' -t sv_steps < <(all_steps <<<"$sv_job")
    n_vrun=0; vrun_i=-1; inst_i=-1; up_ok=0
    for i in "${!sv_steps[@]}"; do
      s="${sv_steps[$i]}"
      if grep -Eq "$VRUN_RE" <<<"$s"; then n_vrun=$((n_vrun + 1)); vrun_i=$i; fi
      if [ "$inst_i" -lt 0 ] && grep -Eq "$INSTALL_RE" <<<"$s"; then inst_i=$i; fi
      if grep -Eq 'uses: actions/upload-artifact' <<<"$s" && grep -Eq '^ +(- )?if: always\(\)' <<<"$s" &&
         grep -Eq 'path: test-results/?[ ,}]' <<<"$s" &&
         grep -Eq "name: '?results-scripts-volume-\\\$\\{\\{[[:space:]]*matrix\\.shard[[:space:]]*\\}\\}'?[ ,}]" <<<"$s"; then up_ok=1; fi
    done
    check 'scripts-volume: exactly one step runs bash scripts/tests/run.sh volume ${{ matrix.shard }}' test "$n_vrun" = 1
    check 'scripts-volume: pnpm install --frozen-lockfile comes in an earlier step' \
      test "$inst_i" -ge 0 -a "$vrun_i" -gt "$inst_i"
    check 'scripts-volume: mkdir -p test-results runs before run.sh volume' bash -c '
      s="$1"; [ -n "$s" ] || exit 1
      pre="${s%%bash scripts/tests/run.sh volume*}"
      [ "$pre" != "$s" ] && grep -Eq "mkdir[[:space:]]+-p[[:space:]]+test-results" <<<"$pre"' _ "$(printf '%s' "$sv_job")"
    check 'scripts-volume: an if: always() upload of test-results/ named results-scripts-volume-${{ matrix.shard }}' test "$up_ok" = 1
    check 'scripts-volume: no continue-on-error, || true, || :, || exit 0, set +e or secrets.' bash -c '
      ! grep -Eq "$1|continue-on-error|secrets\." <<<"$2"' _ "$LOOSE_RE" "$sv_job"
  fi

  echo "# 19. 05 A19b: evidence summary needs scripts-volume"
  sum_job="$(job_of "$CI" summary)"
  sum_needs="$(grep -E '^    needs:[[:space:]]*\[' <<<"$sum_job" | head -n 1 | sed -E 's/^[^[]*\[//; s/\].*$//; s/[[:space:]]//g')"
  if ! tr ',' '\n' <<<"$sum_needs" | grep -qx 'scripts-volume'; then
    bad 'regression-wiring: ci.yml summary needs lacks scripts-volume'
  else
    ok 'ci.yml summary needs contains scripts-volume'
  fi
  check 'ci.yml summary needs contains unit' bash -c 'tr "," "\n" <<<"$1" | grep -qx unit' _ "$sum_needs"
  check "ci.yml summary if unchanged: always() && needs.changes.outputs.code == 'true'" \
    grep -Eq "^    if:[[:space:]]*always\(\)[[:space:]]*&&[[:space:]]*needs\.changes\.outputs\.code[[:space:]]*==[[:space:]]*'true'[[:space:]]*$" <<<"$sum_job"
fi

echo "# 20. 05 A19b: package.json test and test:unit scripts"
PKG="$(cd "$(dirname "$0")/../.." && pwd)/package.json"
pkg_test="$(node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String((p.scripts||{}).test??"<missing>"))' "$PKG" 2>/dev/null || echo '<unreadable>')"
pkg_unit="$(node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const s=(p.scripts||{})["test:unit"];process.stdout.write(s===undefined?"<missing>":String(s))' "$PKG" 2>/dev/null || echo '<unreadable>')"
check 'package.json scripts.test is exactly: pnpm -r --if-present test && bash scripts/tests/run.sh' \
  test "$pkg_test" = 'pnpm -r --if-present test && bash scripts/tests/run.sh'
if [ "$pkg_unit" = '<missing>' ]; then
  bad 'regression-wiring: package.json scripts.test:unit missing'
else
  check 'package.json scripts["test:unit"] is exactly: pnpm -r --if-present test && bash scripts/tests/run.sh fast' \
    test "$pkg_unit" = 'pnpm -r --if-present test && bash scripts/tests/run.sh fast'
fi

echo "# 21. 05 A19b: run.sh modes (fast / volume shards split by one regex)"
RUNSH="$(cd "$(dirname "$0")" && pwd)/run.sh"
VGUARD="$(cd "$(dirname "$0")" && pwd)/seed-volume-guard.test.ts"
check 'run.sh assigns VOLUME_SHARD_RE exactly once' test "$(grep -Ec '(^|[^A-Za-z0-9_])VOLUME_SHARD_RE=' "$RUNSH" || true)" = 1
check 'run.sh: shard 1 uses --test-name-pattern="$VOLUME_SHARD_RE", shard 2 --test-skip-pattern="$VOLUME_SHARD_RE" (one each)' bash -c '
  code="$(grep -Ev "^[[:space:]]*#" "$1")"
  [ "$(grep -Fo -- "--test-name-pattern=\"\$VOLUME_SHARD_RE\"" <<<"$code" | wc -l)" = 1 ] || exit 1
  [ "$(grep -Fo -- "--test-skip-pattern=\"\$VOLUME_SHARD_RE\"" <<<"$code" | wc -l)" = 1 ] || exit 1
  [ "$(grep -Eo -- "--test-(name|skip)-pattern" <<<"$code" | wc -l)" = 2 ] || exit 1
  l="$(grep -F -- "--test-name-pattern=" <<<"$code")"
  c="[ \"\$shard\" = 1 ]"; n="--test-name-pattern=\"\$VOLUME_SHARD_RE\""; k="--test-skip-pattern=\"\$VOLUME_SHARD_RE\""
  a="${l%%"$c"*}"; b="${l%%"$n"*}"; e="${l%%else*}"; d="${l%%"$k"*}"
  [ "$a" != "$l" ] && [ "$b" != "$l" ] && [ "$e" != "$l" ] && [ "$d" != "$l" ] &&
  [ "${#a}" -lt "${#b}" ] && [ "${#b}" -lt "${#e}" ] && [ "${#e}" -lt "${#d}" ]' _ "$RUNSH"
check 'run.sh: fast mode excludes exactly ./seed-volume-guard.test.ts from ./*.test.ts' bash -c '
  f="$1"
  grep -Eq "^VOLUME_FILE=\./seed-volume-guard\.test\.ts$" "$f" &&
  grep -Fq "if [ \"\$mode\" = fast ] && [ \"\$f\" = \"\$VOLUME_FILE\" ]; then continue; fi" "$f" &&
  [ "$(grep -c "continue" "$f")" = 1 ] && grep -Fq "for f in ./*.test.ts; do" "$f"' _ "$RUNSH"
check 'run.sh: JUnit destinations junit-scripts.xml and junit-scripts-volume-$shard.xml' bash -c '
  grep -Fq "../../test-results/junit-scripts.xml" "$1" && grep -Fq "../../test-results/junit-scripts-volume-\$shard.xml" "$1"' _ "$RUNSH"
check 'run.sh: a volume shard with 0 <testcase fails ("volume shard <n> ran 0 tests"); missing volume file exits 1' bash -c '
  grep -Fq "<testcase" "$1" && grep -Fq "scripts/tests: volume shard \$shard ran 0 tests" "$1" &&
  grep -Fq "scripts/tests: seed-volume-guard.test.ts missing\"; exit 1" "$1"' _ "$RUNSH"
check 'run.sh: a bad mode or shard exits 2 (bogus, volume, volume 3, fast x, all)' bash -c '
  for a in "bogus" "volume" "volume 3" "fast x" "all"; do bash "$1" $a >/dev/null 2>&1; [ "$?" = 2 ] || exit 1; done' _ "$RUNSH"
check 'run.sh: each shard is non-empty on seed-volume-guard.test.ts (>= 1 top-level test name matches VOLUME_SHARD_RE, >= 1 does not)' bash -c '
  re="$(sed -nE "s/^VOLUME_SHARD_RE='"'"'([^'"'"']*)'"'"'$/\1/p" "$1")"
  [ -n "$re" ] || exit 1
  node -e "
    const src = require(\"fs\").readFileSync(process.argv[1], \"utf8\");
    const re = new RegExp(process.argv[2]);
    const names = [...src.matchAll(/^test\(\x27((?:[^\x27\\\\]|\\\\.)*)\x27/gm)].map((m) => m[1]);
    const hit = names.filter((n) => re.test(n)).length;
    process.exit(names.length > 0 && hit >= 1 && names.length - hit >= 1 ? 0 : 1);
  " "$2" "$re"' _ "$RUNSH" "$VGUARD"

# regression.yml (maint nightly-green T1 (c); sdlc/maint/nightly-green.md §6.1 E, §6.6, §8, §16 R4; owner 11 Dec 2026,
# decisions 2, 7, 8). Numbered after 21 (cases 17-21 were taken by 05 A19b). New cases only; 1-21 unchanged.
# 22. drift step (a): exactly one step runs `bash scripts/ci/migration-history-check.sh test-results/migrations.txt`; it
#     is the step that runs `supabase migration list --remote` (check after the list) and still runs
#     `supabase db diff --remote` after the check; the old inline awk (`gsub(/ /,"",l)`) is gone; the check line writes
#     to test-results/drift.txt and holds no ${{ }}; the check swallows nothing (no || true/:/exit 0 on its line, no
#     set +e or continue-on-error in the step; the existing report-only `grep … || true` lines are untouched); a pipe on
#     the check line needs `set -o pipefail` in the step or `PIPESTATUS[0]` on the line, because Actions runs
#     `bash -e` without pipefail.
# 23. both notify steps call `node scripts/ci/nightly-issue.ts` (contract: scripts/tests/nightly-issue.test.ts):
#     suite: exactly one step, `--job regression --result …`, `if:` has always() and TARGET == 'dev' (comments on green
#     nights too; the tracking titles are dev's); notify-android: job `needs: android`, job `if:` has always(),
#     actions/checkout and actions/setup-node (node-version 22: the script is .ts) before exactly one step running it
#     with `--job android --result …`. Each node line holds no ${{ }} (values come through env). Each notify step gets
#     GH_TOKEN from github.token and nothing else secret: no SUPABASE_SERVICE_ROLE_KEY, FIXTURE_PIN, DEV_DB_URL or
#     `secrets.` in the step (R4), and the notify-android job has none at all.
# 24. no step creates issues directly any more: no `gh api …/issues … -f title=` and no `gh issue create` in
#     regression.yml.
# 25. dev growth report (§6.1 E): exactly one step runs `bash scripts/ci/dev-growth-report.sh`, named "dev growth
#     report" (case-insensitive substring), `if: always() && env.TARGET == 'dev'`, after the Web e2e step and not between
#     the two "(b) Query timing" steps (§11 (iii)); it gets SUPABASE_SERVICE_ROLE_KEY (dev-gated or plain secret) and
#     nothing prints it; its run line holds no ${{ }}. The script (behaviour, curl stub on PATH): for a target outside
#     scripts/assert-dev-ref.sh's allow-list (look-alike host, other project, empty) it exits non-zero, sends no curl
#     and never prints the key; statically, its first non-comment `assert-dev-ref.sh` line comes before its first
#     non-comment `curl` line.
NOTIFY_RE='node[[:space:]]+scripts/ci/nightly-issue\.ts'
MHC_RE='bash[[:space:]]+scripts/ci/migration-history-check\.sh[[:space:]]+test-results/migrations\.txt'
GROWTH_RE='bash[[:space:]]+scripts/ci/dev-growth-report\.sh'

echo "# 22. maint nightly-green: drift step uses scripts/ci/migration-history-check.sh"
mhc_step="$(steps_matching "$MHC_RE")"
if [ -z "$mhc_step" ]; then
  bad 'regression-wiring: no step runs bash scripts/ci/migration-history-check.sh test-results/migrations.txt'
else
  check 'exactly one step runs bash scripts/ci/migration-history-check.sh test-results/migrations.txt' test "$(count_steps "$MHC_RE")" = 1
  check 'the check runs in the step that lists migrations (supabase migration list --remote), after the list' bash -c '
    s="$1"
    l="$(grep -En "supabase[[:space:]]+migration[[:space:]]+list[[:space:]]+--remote" <<<"$s" | head -n 1 | cut -d: -f1)"
    c="$(grep -En "$2" <<<"$s" | head -n 1 | cut -d: -f1)"
    [ -n "$l" ] && [ -n "$c" ] && [ "$c" -gt "$l" ]' _ "$mhc_step" "$MHC_RE"
  check 'the same step still runs supabase db diff --remote after the history check (schema half kept)' bash -c '
    s="$1"
    c="$(grep -En "$2" <<<"$s" | head -n 1 | cut -d: -f1)"
    d="$(grep -En "supabase[[:space:]]+db[[:space:]]+diff[[:space:]]+--remote" <<<"$s" | head -n 1 | cut -d: -f1)"
    [ -n "$c" ] && [ -n "$d" ] && [ "$d" -gt "$c" ]' _ "$mhc_step" "$MHC_RE"
  check 'the old inline awk (gsub(/ /,"",l)) is gone from regression.yml' bash -c '! grep -Fq "gsub(/ /,\"\",l)" "$1"' _ "$WF"
  check 'the check line writes to test-results/drift.txt and holds no ${{ }}' bash -c '
    line="$(grep -E "$1" <<<"$2" | head -n 1)"
    grep -Fq "test-results/drift.txt" <<<"$line" && ! grep -Fq "\${{" <<<"$line"' _ "$MHC_RE" "$mhc_step"
  # The step's existing `grep … > default-privileges.sql || true` lines (report-only, unchanged) stay allowed; the check
  # line itself and the step as a whole may not swallow a failure.
  check 'the history check swallows nothing (no || true/:/exit 0 on its line; no set +e or continue-on-error: true in the step)' bash -c '
    line="$(grep -E "$2" <<<"$3" | head -n 1)"
    ! grep -Eq "$1" <<<"$line" && ! grep -Eq "set[[:space:]]+\+e|continue-on-error:[[:space:]]*true" <<<"$3"' _ "$LOOSE_RE" "$MHC_RE" "$mhc_step"
  check 'a pipe on the check line keeps its exit code (set -o pipefail in the step, or PIPESTATUS[0] on the line)' bash -c '
    line="$(grep -E "$1" <<<"$2" | head -n 1)"
    rest="${line#*migration-history-check.sh}"
    grep -Fq "|" <<<"$rest" || exit 0
    grep -Eq "set[[:space:]]+-[a-z]*o[[:space:]]+pipefail|set[[:space:]]+-o[[:space:]]+pipefail" <<<"$2" || grep -Fq "PIPESTATUS[0]" <<<"$line"' _ "$MHC_RE" "$mhc_step"
fi

echo "# 23. maint nightly-green: notify steps call scripts/ci/nightly-issue.ts (GH_TOKEN only)"
NO_SECRET_RE='SUPABASE_SERVICE_ROLE_KEY|FIXTURE_PIN|DEV_DB_URL|secrets\.'
GH_TOKEN_RE='^[[:space:]]+GH_TOKEN:[[:space:]]*\$\{\{[[:space:]]*github\.token[[:space:]]*\}\}[[:space:]]*$'
suite_job="$(job_of "$WF" suite)"
mapfile -d $'\036' -t suite_steps < <(all_steps <<<"$suite_job")
n_sn=0; sn_step=''
for s in "${suite_steps[@]}"; do
  if grep -Eq "$NOTIFY_RE" <<<"$s"; then n_sn=$((n_sn + 1)); sn_step="$s"; fi
done
if [ "$n_sn" = 0 ]; then
  bad 'regression-wiring: suite job: no step runs node scripts/ci/nightly-issue.ts'
else
  check 'suite job: exactly one step runs node scripts/ci/nightly-issue.ts' test "$n_sn" = 1
  check 'suite notify line: --job regression and --result, no ${{ }} on the line' bash -c '
    line="$(grep -E "$1" <<<"$2" | head -n 1)"
    grep -Eq "\-\-job[[:space:]]+regression([[:space:]]|$)" <<<"$line" && grep -Eq "\-\-result[[:space:]]" <<<"$line" &&
    ! grep -Fq "\${{" <<<"$line"' _ "$NOTIFY_RE" "$sn_step"
  check "suite notify step: if: has always() and TARGET == 'dev' (green nights comment too)" bash -c '
    f="$(grep -E "^ +(- )?if:" <<<"$1" | head -n 1)"
    grep -Fq "always()" <<<"$f" && grep -Eq "TARGET[[:space:]]*==[[:space:]]*.dev." <<<"$f"' _ "$sn_step"
  check 'suite notify step: GH_TOKEN: ${{ github.token }}' grep -Eq "$GH_TOKEN_RE" <<<"$sn_step"
  check 'suite notify step: no SUPABASE_SERVICE_ROLE_KEY, FIXTURE_PIN, DEV_DB_URL or secrets. (R4)' \
    bash -c '! grep -Eq "$1" <<<"$2"' _ "$NO_SECRET_RE" "$sn_step"
fi
na_job="$(job_of "$WF" notify-android)"
mapfile -d $'\036' -t na_steps < <(all_steps <<<"$na_job")
n_na=0; na_i=-1; co_i=-1; sn_i=-1; na_step=''
for i in "${!na_steps[@]}"; do
  s="${na_steps[$i]}"
  if grep -Eq "$NOTIFY_RE" <<<"$s"; then n_na=$((n_na + 1)); na_i=$i; na_step="$s"; fi
  if [ "$co_i" -lt 0 ] && grep -Eq 'uses:[[:space:]]*actions/checkout@' <<<"$s"; then co_i=$i; fi
  if [ "$sn_i" -lt 0 ] && grep -Eq 'uses:[[:space:]]*actions/setup-node@' <<<"$s" && grep -Eq 'node-version:[[:space:]]*'"'"'?22' <<<"$s"; then sn_i=$i; fi
done
if [ "$n_na" = 0 ]; then
  bad 'regression-wiring: notify-android job: no step runs node scripts/ci/nightly-issue.ts'
else
  check 'notify-android: exactly one step runs node scripts/ci/nightly-issue.ts' test "$n_na" = 1
  check 'notify-android: needs: android' grep -Eq '^    needs:[[:space:]]*\[?[[:space:]]*android[[:space:]]*\]?[[:space:]]*$' <<<"$na_job"
  check 'notify-android: job if: has always() (green nights comment too)' \
    bash -c 'grep -E "^    if:" <<<"$1" | head -n 1 | grep -Fq "always()"' _ "$na_job"
  check 'notify-android: actions/checkout and actions/setup-node (node-version 22) come before the node step' \
    test "$co_i" -ge 0 -a "$sn_i" -ge 0 -a "$na_i" -gt "$co_i" -a "$na_i" -gt "$sn_i"
  check 'notify-android line: --job android and --result, no ${{ }} on the line' bash -c '
    line="$(grep -E "$1" <<<"$2" | head -n 1)"
    grep -Eq "\-\-job[[:space:]]+android([[:space:]]|$)" <<<"$line" && grep -Eq "\-\-result[[:space:]]" <<<"$line" &&
    ! grep -Fq "\${{" <<<"$line"' _ "$NOTIFY_RE" "$na_step"
  check 'notify-android step: GH_TOKEN: ${{ github.token }}' grep -Eq "$GH_TOKEN_RE" <<<"$na_step"
  check 'notify-android job: no SUPABASE_SERVICE_ROLE_KEY, FIXTURE_PIN, DEV_DB_URL or secrets. anywhere (R4)' \
    bash -c '! grep -Eq "$1" <<<"$2"' _ "$NO_SECRET_RE" "$na_job"
fi

echo "# 24. maint nightly-green: no step opens a per-night issue directly"
check 'regression.yml has no gh api …/issues … -f title= line' bash -c '! grep -E "gh[[:space:]]+api[^#]*issues" "$1" | grep -Eq "(-f|--raw-field|-F|--field)[[:space:]]+\"?title="' _ "$WF"
check 'regression.yml has no gh issue create' bash -c '! grep -Eq "gh[[:space:]]+issue[[:space:]]+create" "$1"' _ "$WF"

echo "# 25. maint nightly-green: dev growth report step (counts only, guarded)"
growth_step="$(steps_matching "$GROWTH_RE")"
GROWTH_SH="$(cd "$(dirname "$0")/../.." && pwd)/scripts/ci/dev-growth-report.sh"
if [ -z "$growth_step" ]; then
  bad 'regression-wiring: no step runs bash scripts/ci/dev-growth-report.sh'
else
  check 'exactly one step runs bash scripts/ci/dev-growth-report.sh' test "$(count_steps "$GROWTH_RE")" = 1
  check 'the growth step is named "dev growth report"' bash -c 'grep -Ei "^ +(- )?name:.*dev growth report" <<<"$1" >/dev/null' _ "$growth_step"
  check "the growth step runs if: always() && env.TARGET == 'dev'" \
    grep -Eq "^ +(- )?if:[[:space:]]*always\(\)[[:space:]]*&&[[:space:]]*env\.TARGET[[:space:]]*==[[:space:]]*'dev'[[:space:]]*$" <<<"$growth_step"
  check 'the growth step gets SUPABASE_SERVICE_ROLE_KEY' grep -Eq '^[[:space:]]+SUPABASE_SERVICE_ROLE_KEY:[[:space:]]*\$\{\{' <<<"$growth_step"
  check 'the growth step never prints the key and its run line holds no ${{ }}' bash -c '
    ! grep -E "(echo|printf|tee)" <<<"$1" | grep -Eq "SUPABASE_SERVICE_ROLE_KEY" &&
    ! grep -E "$2" <<<"$1" | grep -Fq "\${{"' _ "$growth_step" "$GROWTH_RE"
  web_line="$(grep -En 'name:[[:space:]]+Web e2e' "$WF" | head -n 1 | cut -d: -f1)"
  g_line="$(grep -En "$GROWTH_RE" "$WF" | head -n 1 | cut -d: -f1)"
  t1_line="$(grep -En 'name:[[:space:]]+\(b\) Query timing on seeded volume' "$WF" | head -n 1 | cut -d: -f1)"
  t2_line="$(grep -En 'name:[[:space:]]+\(b\) Query timing \(staging/prod\)' "$WF" | head -n 1 | cut -d: -f1)"
  check 'the growth step comes after the Web e2e step' test "${web_line:-0}" -gt 0 -a "${g_line:-0}" -gt "${web_line:-0}"
  check 'the growth step is not between the two (b) Query timing steps (§11 (iii))' \
    bash -c '[ "$2" -gt 0 ] && [ "$3" -gt 0 ] && ! { [ "$1" -gt "$2" ] && [ "$1" -lt "$3" ]; }' _ "${g_line:-0}" "${t1_line:-0}" "${t2_line:-0}"
fi
if [ ! -f "$GROWTH_SH" ]; then
  bad 'regression-wiring: scripts/ci/dev-growth-report.sh missing'
else
  check 'dev-growth-report.sh: the first assert-dev-ref.sh line comes before the first curl line (comments ignored)' bash -c '
    code="$(grep -nEv "^[[:space:]]*#" "$1")"
    a="$(grep -E "assert-dev-ref\.sh" <<<"$code" | head -n 1 | cut -d: -f1)"
    c="$(grep -E "(^|[^A-Za-z_-])curl([[:space:]]|$)" <<<"$code" | head -n 1 | cut -d: -f1)"
    [ -n "$a" ] && [ -n "$c" ] && [ "$a" -lt "$c" ]' _ "$GROWTH_SH"
  GTMP="$(mktemp -d)"
  mkdir -p "$GTMP/bin"
  printf '#!/usr/bin/env bash\necho "curl $*" >> "%s/curl.log"\nexit 0\n' "$GTMP" > "$GTMP/bin/curl"
  chmod +x "$GTMP/bin/curl"
  PLANT='growth-planted-key-not-a-secret-7f3a'
  for tgt in 'https://ywubiirafqprhipoihak.supabase.co.evil.example' 'https://abcdefghijklmnopqrst.supabase.co' 'https://example.com' ''; do
    rm -f "$GTMP/curl.log"
    gout="$(cd "$GTMP" && env PATH="$GTMP/bin:$PATH" SUPABASE_URL="$tgt" SUPABASE_SERVICE_ROLE_KEY="$PLANT" bash "$GROWTH_SH" 2>&1)"; grc=$?
    check "dev-growth-report.sh refuses target '${tgt:-<empty>}': exit non-zero, no curl, key never printed" \
      bash -c '[ "$1" != 0 ] && [ ! -s "$2/curl.log" ] && ! grep -Fq "$3" <<<"$4"' _ "$grc" "$GTMP" "$PLANT" "$gout"
  done
  rm -rf "$GTMP"
fi

echo "# 26. maint nightly-green review-fix N-1: the suite notify step blanks the Vercel bypass secret (job-level env)"
# The suite job's env holds VERCEL_AUTOMATION_BYPASS_SECRET for Playwright; the step that runs nightly-issue.ts needs
# no secret (R4), so its own env must override it with an empty string ('' or "").
if [ -z "${sn_step:-}" ]; then
  bad 'regression-wiring 26: suite job: no step runs node scripts/ci/nightly-issue.ts'
else
  check "suite notify step env: VERCEL_AUTOMATION_BYPASS_SECRET: '' (empty string)" \
    grep -Eq "^[[:space:]]+VERCEL_AUTOMATION_BYPASS_SECRET:[[:space:]]*(''|\"\")[[:space:]]*$" <<<"$sn_step"
fi

# ci.yml (06 step 3, M1b; 06 spec "Data model changes -> CI wiring", AC-19, owner decision 4) ----------------------
# Numbered after 26 (maint nightly-green). New cases only; 1-26 unchanged except case 12 (06 change #6, R-1).
# 27. the db job has exactly one step named "Migration test 06 downs" and exactly one step (in the whole workflow)
#     running `bash supabase/tests/migrations/06_down.test.sh 2>&1 | tee test-results/db-migrations-06.tap;
#     test ${PIPESTATUS[0]} -eq 0`; they are the same step, after the 05 downs step, not skipped by an if:, with no
#     failure swallowing; the step right after it is "Re-disable wp-* cron jobs after Migration test 06 downs (local
#     stack only; 05 A21b)" (its content is checked by case 12).
# 28. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-06.tap to
#     junit-db-migrations-06.xml.
echo "# 27. 06 step 3: ci.yml db job runs the 06 downs migration test"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  DBJOB6="$(mktemp)"; trap 'rm -f "${DBJOB5:-}" "${DBJOB:-}" "$DBJOB6"' EXIT
  job_of "$CI" db > "$DBJOB6"
  DOWN06_RE='bash[[:space:]]+supabase/tests/migrations/06_down\.test\.sh'
  PIPE06_RE='bash[[:space:]]+supabase/tests/migrations/06_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-06\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  n_named06="$(grep -Ec '^ +(- )?name:[[:space:]]+Migration test 06 downs[[:space:]]*$' "$DBJOB6" || true)"
  if [ "$n_named06" = 0 ]; then
    bad 'regression-wiring: ci.yml db job has no "Migration test 06 downs" step'
  else
    down06_step="$(steps_matching "$DOWN06_RE" "$DBJOB6")"
    check 'ci.yml db job: exactly one step named "Migration test 06 downs"' test "$n_named06" = 1
    check 'ci.yml has a 06 downs step: exactly one db-job step runs bash supabase/tests/migrations/06_down.test.sh' \
      test "$(count_steps "$DOWN06_RE" "$DBJOB6")" = 1
    check 'ci.yml: no step outside the db job runs 06_down.test.sh (exactly one in the workflow)' \
      test "$(count_steps "$DOWN06_RE" "$CI")" = 1
    check 'ci.yml the step running 06_down.test.sh is the one named "Migration test 06 downs"' \
      bash -c '[ -n "$1" ] && grep -Eq "^ +(- )?name:[[:space:]]+Migration test 06 downs[[:space:]]*$" <<<"$1"' _ "$down06_step"
    check 'ci.yml 06 downs step tees into test-results/db-migrations-06.tap and checks ${PIPESTATUS[0]}' \
      bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE06_RE" "$down06_step"
    check 'ci.yml 06 downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
      bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down06_step"
    check 'ci.yml 06 downs step is not skipped by an if: (runs whenever the 05 downs step passed)' \
      bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down06_step"
    d05b_line="$(grep -En 'bash[[:space:]]+supabase/tests/migrations/05_down\.test\.sh' "$DBJOB6" | head -n 1 | cut -d: -f1)"
    d06_line="$(grep -En "$DOWN06_RE" "$DBJOB6" | head -n 1 | cut -d: -f1)"
    check 'ci.yml 06 downs step comes after the 05 downs step in the db job' \
      test "${d05b_line:-0}" -gt 0 -a "${d06_line:-0}" -gt "${d05b_line:-0}"
    mapfile -d $'\036' -t db6_steps < <(all_steps < "$DBJOB6")
    next06=''
    for i in "${!db6_steps[@]}"; do
      if grep -Eq "$DOWN06_RE" <<<"${db6_steps[$i]}"; then next06="${db6_steps[$((i + 1))]:-}"; break; fi
    done
    check 'ci.yml the step right after the 06 downs step is "Re-disable wp-* cron jobs after Migration test 06 downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 06 downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$next06" "$(step_name "$next06")" "$CRON_STEP_RE"
  fi

  echo "# 28. 06 step 3: ci.yml db job converts the 06 downs TAP to JUnit"
  JUNIT06_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-06\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-06\.xml'
  junit6_step="$(steps_matching 'tap-junit' "$DBJOB6")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-06.tap -> junit-db-migrations-06.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT06_RE" "$junit6_step"
  check 'ci.yml the TAP to JUnit step with the 06 line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT06_RE" "$junit6_step"
fi

# ci.yml + regression.yml (07-A step A6; 07 spec AC-16, Test strategy §6, plan A6) ----------------------------------
# New cases only; 1-28 unchanged except case 12 (07 spec §9 #11, ruled).
# 29. the db job has exactly one step named "Migration test 07 downs" and exactly one step (in the whole workflow)
#     running `bash supabase/tests/migrations/07_down.test.sh 2>&1 | tee test-results/db-migrations-07.tap;
#     test ${PIPESTATUS[0]} -eq 0`; they are the same step, after the 06 downs step, not skipped by an if:, with no
#     failure swallowing; the step right after it is "Re-disable wp-* cron jobs after Migration test 07 downs (local
#     stack only; 05 A21b)" (its content is checked by case 12).
# 30. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-07.tap to
#     junit-db-migrations-07.xml.
# 31. regression.yml: the hosted Deno functions step (the one running console-admin.test.ts) also runs
#     supabase/tests/functions/console-admin-adjust.test.ts: not skipped on dev, gets the service key, swallows nothing.
echo "# 29. 07-A A6: ci.yml db job runs the 07 downs migration test"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  DBJOB7="$(mktemp)"; trap 'rm -f "${DBJOB5:-}" "${DBJOB:-}" "${DBJOB6:-}" "$DBJOB7"' EXIT
  job_of "$CI" db > "$DBJOB7"
  DOWN07_RE='bash[[:space:]]+supabase/tests/migrations/07_down\.test\.sh'
  PIPE07_RE='bash[[:space:]]+supabase/tests/migrations/07_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-07\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  n_named07="$(grep -Ec '^ +(- )?name:[[:space:]]+Migration test 07 downs[[:space:]]*$' "$DBJOB7" || true)"
  if [ "$n_named07" = 0 ]; then
    bad 'regression-wiring: ci.yml db job has no "Migration test 07 downs" step'
  else
    down07_step="$(steps_matching "$DOWN07_RE" "$DBJOB7")"
    check 'ci.yml db job: exactly one step named "Migration test 07 downs"' test "$n_named07" = 1
    check 'ci.yml has a 07 downs step: exactly one db-job step runs bash supabase/tests/migrations/07_down.test.sh' \
      test "$(count_steps "$DOWN07_RE" "$DBJOB7")" = 1
    check 'ci.yml: no step outside the db job runs 07_down.test.sh (exactly one in the workflow)' \
      test "$(count_steps "$DOWN07_RE" "$CI")" = 1
    check 'ci.yml the step running 07_down.test.sh is the one named "Migration test 07 downs"' \
      bash -c '[ -n "$1" ] && grep -Eq "^ +(- )?name:[[:space:]]+Migration test 07 downs[[:space:]]*$" <<<"$1"' _ "$down07_step"
    check 'ci.yml 07 downs step tees into test-results/db-migrations-07.tap and checks ${PIPESTATUS[0]}' \
      bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE07_RE" "$down07_step"
    check 'ci.yml 07 downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
      bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down07_step"
    check 'ci.yml 07 downs step is not skipped by an if: (runs whenever the 06 downs step passed)' \
      bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down07_step"
    d06b_line="$(grep -En 'bash[[:space:]]+supabase/tests/migrations/06_down\.test\.sh' "$DBJOB7" | head -n 1 | cut -d: -f1)"
    d07_line="$(grep -En "$DOWN07_RE" "$DBJOB7" | head -n 1 | cut -d: -f1)"
    check 'ci.yml 07 downs step comes after the 06 downs step in the db job' \
      test "${d06b_line:-0}" -gt 0 -a "${d07_line:-0}" -gt "${d06b_line:-0}"
    mapfile -d $'\036' -t db7_steps < <(all_steps < "$DBJOB7")
    next07=''
    for i in "${!db7_steps[@]}"; do
      if grep -Eq "$DOWN07_RE" <<<"${db7_steps[$i]}"; then next07="${db7_steps[$((i + 1))]:-}"; break; fi
    done
    check 'ci.yml the step right after the 07 downs step is "Re-disable wp-* cron jobs after Migration test 07 downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 07 downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$next07" "$(step_name "$next07")" "$CRON_STEP_RE"
  fi

  echo "# 30. 07-A A6: ci.yml db job converts the 07 downs TAP to JUnit"
  JUNIT07_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-07\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-07\.xml'
  junit7_step="$(steps_matching 'tap-junit' "$DBJOB7")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-07.tap -> junit-db-migrations-07.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT07_RE" "$junit7_step"
  check 'ci.yml the TAP to JUnit step with the 07 line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT07_RE" "$junit7_step"
fi

echo "# 31. 07-A A6: console-admin-adjust.test.ts joins the hosted Deno list"
deno_step31="$(steps_matching 'deno[[:space:]]+test.*supabase/tests/functions/console-admin\.test\.ts')"
check 'the hosted Deno functions step (the one running console-admin.test.ts) lists supabase/tests/functions/console-admin-adjust.test.ts' \
  bash -c '[ -n "$1" ] && grep -Eq "deno[[:space:]]+test[^#]*[[:space:]]supabase/tests/functions/console-admin-adjust\.test\.ts([[:space:]]|$)" <<<"$1"' _ "$deno_step31"
check 'that step (console-admin-adjust) is not skipped on dev, gets the service key and has no || true, || :, || exit 0, set +e or continue-on-error: true' \
  bash -c '[ -n "$2" ] && ! grep -Eq "^ +if:.*TARGET *(!= *.dev.|== *.(staging|prod).)" <<<"$2" && grep -Eq "^[[:space:]]+SUPABASE_SERVICE_ROLE_KEY:" <<<"$2" && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$deno_step31"

# ci.yml + regression.yml (07-B step B7; 07-B spec AC-B12, Test strategy §6, §9 #14 and #18; owner B-3 (a), 15 Dec) -----
# New cases only; 1-31 unchanged except case 12 (§9 #14, ruled). `07b_down` matches neither DOWN07_RE nor the 07 step
# name, so cases 29-30 stay as they are; MIGTEST_RE counts it in case 12.
# 32. the db job has exactly one step named "Migration test 07-B downs" and exactly one step (in the whole workflow)
#     running `bash supabase/tests/migrations/07b_down.test.sh 2>&1 | tee test-results/db-migrations-07b.tap;
#     test ${PIPESTATUS[0]} -eq 0`; they are the same step, after the 07 downs step, not skipped by an if:, with no
#     failure swallowing; the step right after it is "Re-disable wp-* cron jobs after Migration test 07-B downs (local
#     stack only; 05 A21b)" (its content is checked by case 12).
# 33. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-07b.tap to
#     junit-db-migrations-07b.xml.
# 34. regression.yml: the hosted Deno functions step (the one running console-admin.test.ts) also runs
#     supabase/tests/functions/queue-action-guest.test.ts: not skipped on dev, gets the service key, swallows nothing.
echo "# 32. 07-B B7: ci.yml db job runs the 07-B downs migration test"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  DBJOB7B="$(mktemp)"; trap 'rm -f "${DBJOB5:-}" "${DBJOB:-}" "${DBJOB6:-}" "${DBJOB7:-}" "$DBJOB7B"' EXIT
  job_of "$CI" db > "$DBJOB7B"
  DOWN07B_RE='bash[[:space:]]+supabase/tests/migrations/07b_down\.test\.sh'
  PIPE07B_RE='bash[[:space:]]+supabase/tests/migrations/07b_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-07b\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  n_named07b="$(grep -Ec '^ +(- )?name:[[:space:]]+Migration test 07-B downs[[:space:]]*$' "$DBJOB7B" || true)"
  if [ "$n_named07b" = 0 ]; then
    bad 'regression-wiring: ci.yml db job has no "Migration test 07-B downs" step'
  else
    down07b_step="$(steps_matching "$DOWN07B_RE" "$DBJOB7B")"
    check 'ci.yml db job: exactly one step named "Migration test 07-B downs"' test "$n_named07b" = 1
    check 'ci.yml has a 07-B downs step: exactly one db-job step runs bash supabase/tests/migrations/07b_down.test.sh' \
      test "$(count_steps "$DOWN07B_RE" "$DBJOB7B")" = 1
    check 'ci.yml: no step outside the db job runs 07b_down.test.sh (exactly one in the workflow)' \
      test "$(count_steps "$DOWN07B_RE" "$CI")" = 1
    check 'ci.yml the step running 07b_down.test.sh is the one named "Migration test 07-B downs"' \
      bash -c '[ -n "$1" ] && grep -Eq "^ +(- )?name:[[:space:]]+Migration test 07-B downs[[:space:]]*$" <<<"$1"' _ "$down07b_step"
    check 'ci.yml 07-B downs step tees into test-results/db-migrations-07b.tap and checks ${PIPESTATUS[0]}' \
      bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE07B_RE" "$down07b_step"
    check 'ci.yml 07-B downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
      bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down07b_step"
    check 'ci.yml 07-B downs step is not skipped by an if: (runs whenever the 07 downs step passed)' \
      bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down07b_step"
    d07c_line="$(grep -En 'bash[[:space:]]+supabase/tests/migrations/07_down\.test\.sh' "$DBJOB7B" | head -n 1 | cut -d: -f1)"
    d07b_line="$(grep -En "$DOWN07B_RE" "$DBJOB7B" | head -n 1 | cut -d: -f1)"
    check 'ci.yml 07-B downs step comes after the 07 downs step in the db job' \
      test "${d07c_line:-0}" -gt 0 -a "${d07b_line:-0}" -gt "${d07c_line:-0}"
    mapfile -d $'\036' -t db7b_steps < <(all_steps < "$DBJOB7B")
    next07b=''
    for i in "${!db7b_steps[@]}"; do
      if grep -Eq "$DOWN07B_RE" <<<"${db7b_steps[$i]}"; then next07b="${db7b_steps[$((i + 1))]:-}"; break; fi
    done
    check 'ci.yml the step right after the 07-B downs step is "Re-disable wp-* cron jobs after Migration test 07-B downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 07-B downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$next07b" "$(step_name "$next07b")" "$CRON_STEP_RE"
  fi

  echo "# 33. 07-B B7: ci.yml db job converts the 07-B downs TAP to JUnit"
  JUNIT07B_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-07b\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-07b\.xml'
  junit7b_step="$(steps_matching 'tap-junit' "$DBJOB7B")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-07b.tap -> junit-db-migrations-07b.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT07B_RE" "$junit7b_step"
  check 'ci.yml the TAP to JUnit step with the 07-B line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT07B_RE" "$junit7b_step"
fi

echo "# 34. 07-B B7 (§9 #18): queue-action-guest.test.ts joins the hosted Deno list"
deno_step34="$(steps_matching 'deno[[:space:]]+test.*supabase/tests/functions/console-admin\.test\.ts')"
check 'the hosted Deno functions step (the one running console-admin.test.ts) lists supabase/tests/functions/queue-action-guest.test.ts' \
  bash -c '[ -n "$1" ] && grep -Eq "deno[[:space:]]+test[^#]*[[:space:]]supabase/tests/functions/queue-action-guest\.test\.ts([[:space:]]|$)" <<<"$1"' _ "$deno_step34"
check 'that step (queue-action-guest) is not skipped on dev, gets the service key and has no || true, || :, || exit 0, set +e or continue-on-error: true' \
  bash -c '[ -n "$2" ] && ! grep -Eq "^ +if:.*TARGET *(!= *.dev.|== *.(staging|prod).)" <<<"$2" && grep -Eq "^[[:space:]]+SUPABASE_SERVICE_ROLE_KEY:" <<<"$2" && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$deno_step34"

# ci.yml (08-B step B4; 08-B spec Test strategy §6, §9 #2, R-T3; owner Q-P1 (a), 16 Dec) ---------------------------------
# New cases only; 1-34 unchanged except case 12 (§9 #2, ruled). `08b_down` matches neither DOWN07_RE nor DOWN07B_RE
# (nor any older downs pattern), so cases 9-10, 13-14, 29-30 and 32-33 stay as they are; MIGTEST_RE counts it in case 12.
# No 08-B fn file joins regression.yml (R-T6), so there is no hosted Deno case here.
# 35. the db job has exactly one step named "Migration test 08-B downs" and exactly one step (in the whole workflow)
#     running `bash supabase/tests/migrations/08b_down.test.sh 2>&1 | tee test-results/db-migrations-08b.tap;
#     test ${PIPESTATUS[0]} -eq 0`; they are the same step, after the 07-B downs step, not skipped by an if:, with no
#     failure swallowing; the step right after it is "Re-disable wp-* cron jobs after Migration test 08-B downs (local
#     stack only; 05 A21b)" (its content is checked by case 12).
# 36. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-08b.tap to
#     junit-db-migrations-08b.xml.
echo "# 35. 08-B B4: ci.yml db job runs the 08-B downs migration test"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  DBJOB8B="$(mktemp)"; trap 'rm -f "${DBJOB5:-}" "${DBJOB:-}" "${DBJOB6:-}" "${DBJOB7:-}" "${DBJOB7B:-}" "$DBJOB8B"' EXIT
  job_of "$CI" db > "$DBJOB8B"
  DOWN08B_RE='bash[[:space:]]+supabase/tests/migrations/08b_down\.test\.sh'
  PIPE08B_RE='bash[[:space:]]+supabase/tests/migrations/08b_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-08b\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  n_named08b="$(grep -Ec '^ +(- )?name:[[:space:]]+Migration test 08-B downs[[:space:]]*$' "$DBJOB8B" || true)"
  if [ "$n_named08b" = 0 ]; then
    bad 'regression-wiring: ci.yml db job has no "Migration test 08-B downs" step'
  else
    down08b_step="$(steps_matching "$DOWN08B_RE" "$DBJOB8B")"
    check 'ci.yml db job: exactly one step named "Migration test 08-B downs"' test "$n_named08b" = 1
    check 'ci.yml has a 08-B downs step: exactly one db-job step runs bash supabase/tests/migrations/08b_down.test.sh' \
      test "$(count_steps "$DOWN08B_RE" "$DBJOB8B")" = 1
    check 'ci.yml: no step outside the db job runs 08b_down.test.sh (exactly one in the workflow)' \
      test "$(count_steps "$DOWN08B_RE" "$CI")" = 1
    check 'ci.yml the step running 08b_down.test.sh is the one named "Migration test 08-B downs"' \
      bash -c '[ -n "$1" ] && grep -Eq "^ +(- )?name:[[:space:]]+Migration test 08-B downs[[:space:]]*$" <<<"$1"' _ "$down08b_step"
    check 'ci.yml 08-B downs step tees into test-results/db-migrations-08b.tap and checks ${PIPESTATUS[0]}' \
      bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE08B_RE" "$down08b_step"
    check 'ci.yml 08-B downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
      bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down08b_step"
    check 'ci.yml 08-B downs step is not skipped by an if: (runs whenever the 07-B downs step passed)' \
      bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down08b_step"
    d07b8_line="$(grep -En 'bash[[:space:]]+supabase/tests/migrations/07b_down\.test\.sh' "$DBJOB8B" | head -n 1 | cut -d: -f1)"
    d08b_line="$(grep -En "$DOWN08B_RE" "$DBJOB8B" | head -n 1 | cut -d: -f1)"
    check 'ci.yml 08-B downs step comes after the 07-B downs step in the db job' \
      test "${d07b8_line:-0}" -gt 0 -a "${d08b_line:-0}" -gt "${d07b8_line:-0}"
    mapfile -d $'\036' -t db8b_steps < <(all_steps < "$DBJOB8B")
    next08b=''
    for i in "${!db8b_steps[@]}"; do
      if grep -Eq "$DOWN08B_RE" <<<"${db8b_steps[$i]}"; then next08b="${db8b_steps[$((i + 1))]:-}"; break; fi
    done
    check 'ci.yml the step right after the 08-B downs step is "Re-disable wp-* cron jobs after Migration test 08-B downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 08-B downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$next08b" "$(step_name "$next08b")" "$CRON_STEP_RE"
  fi

  echo "# 36. 08-B B4: ci.yml db job converts the 08-B downs TAP to JUnit"
  JUNIT08B_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-08b\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-08b\.xml'
  junit8b_step="$(steps_matching 'tap-junit' "$DBJOB8B")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-08b.tap -> junit-db-migrations-08b.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT08B_RE" "$junit8b_step"
  check 'ci.yml the TAP to JUnit step with the 08-B line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT08B_RE" "$junit8b_step"
fi


# regression.yml (maint staging-regression R2; plan sdlc/maint/staging-regression/plan.md, owner decision (2), 17 Dec
# 2026). First staging run 50051645023: `supabase db diff --remote` (CLI 3.4.0) wrote only a pg-delta notice (the
# ▲/●/│ decoration lines below, then blank lines) to stdout and no SQL; the filter counted it as SCHEMA DRIFT.
# 37. drift step (a), behaviour: the step's run text from the `supabase db diff --remote` line to the end of the step is
#     executed with `bash -e` (as Actions runs it) in a scratch dir (`scripts/` symlinked to the repo's), with a stub
#     `supabase` on PATH whose `db diff` prints a fixture on stdout (nothing on stderr, exit 0). Contract:
#     A. notice only (exact text of run 50051645023) → exit 0, "live public+private schema matches migrations" in
#        test-results/drift.txt, no "SCHEMA DRIFT" there; the notice is reported to the evidence: its text
#        ("pg-delta does not manage these PostgreSQL object kinds: parameter ACL") is in some file under test-results/
#        other than the CLI's raw output (schema-diff.sql, schema-diff.log) and the drift input schema-diff-objects.sql.
#     B. notice + one SQL line (`CREATE TABLE public.x ();`, or a GRANT line) → non-zero exit, "SCHEMA DRIFT" in
#        drift.txt and the SQL line printed.
#     C. `ALTER DEFAULT PRIVILEGES` lines (alone, and with the notice) → exit 0, matches-migrations, and the lines are
#        still reported in test-results/default-privileges.sql.
#     D. unchanged behaviour: empty output and `--` comment lines only → matches-migrations; a bare SQL line → drift.
# Never reads or prints a secret value (the stub is the only `supabase`; no network).
echo "# 37. maint staging-regression R2: drift filter ignores Supabase CLI notice lines, any SQL still drifts"
DIFF_RE='supabase[[:space:]]+db[[:space:]]+diff[[:space:]]+--remote'
diff_step="$(steps_matching "$DIFF_RE")"
if [ "$(count_steps "$DIFF_RE")" != 1 ] || [ -z "$diff_step" ]; then
  bad 'regression-wiring: expected exactly one step running supabase db diff --remote'
else
  # The run text from the diff line to the end of the step: lines at least as indented as the diff line (blank lines
  # kept), dedented by that indentation.
  DRIFT_SCRIPT="$(awk -v re="$DIFF_RE" '
    !on && $0 ~ re { match($0, /^ */); ind = RLENGTH; on = 1 }
    on {
      if ($0 ~ /^[[:space:]]*$/) { print ""; next }
      match($0, /^ */); if (RLENGTH < ind) exit
      print substr($0, ind + 1)
    }' <<<"$diff_step")"
  ROOT37="$(cd "$(dirname "$0")/../.." && pwd)"
  NOTICE_KEY='pg-delta does not manage these PostgreSQL object kinds: parameter ACL'
  # Exact stdout of `supabase db diff --remote --schema public,private` in run 50051645023 (job 154299318742).
  NOTICE_TEXT="$(printf '%s\n' \
    '│' \
    '▲  pg-delta does not manage these PostgreSQL object kinds: parameter ACL. Changes to these objects are omitted from the generated database diff.' \
    '│' \
    '●  Request pg-delta support:' \
    "│    supabase issue feature --problem 'pg-delta does not manage these PostgreSQL object kinds: parameter ACL' --proposed-solution 'Add pg-delta support for these PostgreSQL object kinds.'")"
  NOTICE_TEXT="${NOTICE_TEXT}"$'\n\n\n\n\n\n\n\n\n\n\n\n'
  ADP_TEXT='ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
'
  # Runs the extracted step text on fixture $1 (file). Sets D37_DIR (scratch dir), D37_RC, D37_OUT (stdout+stderr).
  run_drift() {
    D37_DIR="$(mktemp -d)"
    mkdir -p "$D37_DIR/bin" "$D37_DIR/test-results"
    ln -s "$ROOT37/scripts" "$D37_DIR/scripts"
    cp "$1" "$D37_DIR/fixture.out"
    cat > "$D37_DIR/bin/supabase" <<'STUB'
#!/usr/bin/env bash
if [ "${1:-}" = db ] && [ "${2:-}" = diff ]; then cat "$D37_FIXTURE"; exit 0; fi
echo "supabase stub: unexpected call: $*" >&2; exit 97
STUB
    chmod +x "$D37_DIR/bin/supabase"
    printf '%s\n' "$DRIFT_SCRIPT" > "$D37_DIR/step.sh"
    D37_OUT="$(cd "$D37_DIR" && D37_FIXTURE="$D37_DIR/fixture.out" TARGET=staging PATH="$D37_DIR/bin:$PATH" \
      timeout 60 bash -e step.sh 2>&1)"
    D37_RC=$?
  }
  fx() { local f; f="$(mktemp)"; printf '%s' "$1" > "$f"; echo "$f"; }
  no_drift() { # label
    check "$1: exit 0" test "$D37_RC" = 0
    check "$1: drift.txt says live public+private schema matches migrations" \
      grep -Fq 'live public+private schema matches migrations' "$D37_DIR/test-results/drift.txt"
    check "$1: drift.txt has no SCHEMA DRIFT" bash -c '! grep -Fq "SCHEMA DRIFT" "$1" 2>/dev/null' _ "$D37_DIR/test-results/drift.txt"
  }
  drift() { # label, sql line
    check "$1: non-zero exit" test "$D37_RC" != 0
    check "$1: drift.txt says SCHEMA DRIFT" grep -Fq 'SCHEMA DRIFT' "$D37_DIR/test-results/drift.txt"
    check "$1: the SQL line is printed" grep -Fq -- "$2" <<<"$D37_OUT"
    check "$1: drift.txt does not say the schema matches" \
      bash -c '! grep -Fq "live public+private schema matches migrations" "$1"' _ "$D37_DIR/test-results/drift.txt"
  }
  d37_clean() { rm -rf "$D37_DIR"; }

  f="$(fx "$NOTICE_TEXT")"; run_drift "$f"; rm -f "$f"
  no_drift 'A notice only (run 50051645023)'
  check 'A notice only: the notice is reported to the evidence (a test-results/ file other than schema-diff.sql/.log/-objects.sql)' \
    bash -c 'cd "$1/test-results" && grep -rlF -- "$2" . | grep -Evx "\./(schema-diff\.sql|schema-diff\.log|schema-diff-objects\.sql)" | grep -q .' \
    _ "$D37_DIR" "$NOTICE_KEY"
  d37_clean

  SQL1='CREATE TABLE public.x ();'
  f="$(fx "${NOTICE_TEXT}${SQL1}"$'\n')"; run_drift "$f"; rm -f "$f"
  drift 'B notice + CREATE TABLE' "$SQL1"; d37_clean

  SQL2='GRANT ALL ON TABLE "public"."visits" TO "anon";'
  f="$(fx "${SQL2}"$'\n'"${NOTICE_TEXT}")"; run_drift "$f"; rm -f "$f"
  drift 'B GRANT + notice' "$SQL2"; d37_clean

  f="$(fx "$ADP_TEXT")"; run_drift "$f"; rm -f "$f"
  no_drift 'C ALTER DEFAULT PRIVILEGES only'
  check 'C ALTER DEFAULT PRIVILEGES only: reported in test-results/default-privileges.sql' \
    grep -Fq 'ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";' "$D37_DIR/test-results/default-privileges.sql"
  d37_clean

  f="$(fx "${NOTICE_TEXT}${ADP_TEXT}")"; run_drift "$f"; rm -f "$f"
  no_drift 'C notice + ALTER DEFAULT PRIVILEGES'
  check 'C notice + ALTER DEFAULT PRIVILEGES: still reported in test-results/default-privileges.sql' \
    grep -Fq 'ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";' "$D37_DIR/test-results/default-privileges.sql"
  d37_clean

  f="$(fx '')"; run_drift "$f"; rm -f "$f"
  no_drift 'D empty diff'; d37_clean

  f="$(fx $'-- a comment\n\n  -- indented comment\n')"; run_drift "$f"; rm -f "$f"
  no_drift 'D comment lines only'; d37_clean

  f="$(fx "${SQL1}"$'\n')"; run_drift "$f"; rm -f "$f"
  drift 'D bare CREATE TABLE' "$SQL1"; d37_clean
fi


# regression.yml (maint regression-drift-ports, owner 21 Dec 2026). Nightly 50701136712: drift step (a) could not
# start the `db diff --remote` shadow database: "failed to bind host port 0.0.0.0:54320/tcp: address already in use"
# after ~75 min of hosted test traffic on the runner. Same class as CI #24: ci.yml and android-e2e.yml keep outbound
# (ephemeral) ports below the stack ports 54320-54329; the hosted `suite` job did not.
# 38. job `suite`: exactly one step runs `sudo sysctl -qw net.ipv4.ip_local_port_range="32768 54000"`; it comes before
#     the first `pnpm install` step (so before any test traffic) and before the `supabase db diff --remote` step; it
#     has no `if:` (runs for every target) and swallows no failure.
echo "# 38. maint regression-drift-ports: suite job keeps ephemeral ports below 54000 before any test traffic"
SYSCTL_RE='sudo[[:space:]]+sysctl[[:space:]]+-qw[[:space:]]+net\.ipv4\.ip_local_port_range="32768 54000"'
suite_text="$(job_of "$WF" suite)"
mapfile -d $'\036' -t suite_steps < <(all_steps <<<"$suite_text")
n38=0; sys_i=-1; inst_i=-1; diff_i=-1
for i in "${!suite_steps[@]}"; do
  if grep -Eq "$SYSCTL_RE" <<<"${suite_steps[$i]}"; then n38=$((n38 + 1)); sys_i=$i; fi
  if [ "$inst_i" -lt 0 ] && grep -Eq 'pnpm[[:space:]]+install' <<<"${suite_steps[$i]}"; then inst_i=$i; fi
  if [ "$diff_i" -lt 0 ] && grep -Eq 'supabase[[:space:]]+db[[:space:]]+diff[[:space:]]+--remote' <<<"${suite_steps[$i]}"; then diff_i=$i; fi
done
check 'regression.yml suite job: exactly one step sets ip_local_port_range "32768 54000"' test "$n38" = 1
check 'that step comes before the first pnpm install step' bash -c '[ "$1" -ge 0 ] && [ "$2" -ge 0 ] && [ "$1" -lt "$2" ]' _ "$sys_i" "$inst_i"
check 'that step comes before the supabase db diff --remote step' bash -c '[ "$1" -ge 0 ] && [ "$2" -ge 0 ] && [ "$1" -lt "$2" ]' _ "$sys_i" "$diff_i"
sys_step=""; [ "$sys_i" -ge 0 ] && sys_step="${suite_steps[$sys_i]}"
check 'that step has no if: (runs for every target)' bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$sys_step"
check 'that step has no || true, || :, || exit 0, set +e or continue-on-error: true' \
  bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$sys_step"

# ci.yml (09 step S3; 09 spec Down test D-4 (a), AC-5; plan S3; owner OK Q-P1, 22 Dec 12:18) ---------------------------------
# New cases only; 1-38 unchanged except case 12 (Q-P1). `09_down` matches no older downs pattern (DOWN07_RE, DOWN07B_RE,
# DOWN08B_RE, …), so cases 9-10, 13-14, 29-30, 32-33 and 35-36 stay as they are; MIGTEST_RE counts it in case 12.
# No 09 fn file joins regression.yml, so there is no hosted Deno case here.
# 39. the db job has exactly one step named "Migration test 09 downs" and exactly one step (in the whole workflow)
#     running `bash supabase/tests/migrations/09_down.test.sh 2>&1 | tee test-results/db-migrations-09.tap;
#     test ${PIPESTATUS[0]} -eq 0`; they are the same step, after the 08-B downs step, not skipped by an if:, with no
#     failure swallowing; the step right after it is "Re-disable wp-* cron jobs after Migration test 09 downs (local
#     stack only; 05 A21b)" (its content is checked by case 12).
# 40. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-09.tap to
#     junit-db-migrations-09.xml.
echo "# 39. 09 S3: ci.yml db job runs the 09 downs migration test"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  DBJOB9="$(mktemp)"; trap 'rm -f "${DBJOB5:-}" "${DBJOB:-}" "${DBJOB6:-}" "${DBJOB7:-}" "${DBJOB7B:-}" "${DBJOB8B:-}" "$DBJOB9"' EXIT
  job_of "$CI" db > "$DBJOB9"
  DOWN09_RE='bash[[:space:]]+supabase/tests/migrations/09_down\.test\.sh'
  PIPE09_RE='bash[[:space:]]+supabase/tests/migrations/09_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-09\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  n_named09="$(grep -Ec '^ +(- )?name:[[:space:]]+Migration test 09 downs[[:space:]]*$' "$DBJOB9" || true)"
  if [ "$n_named09" = 0 ]; then
    bad 'regression-wiring: ci.yml db job has no "Migration test 09 downs" step'
  else
    down09_step="$(steps_matching "$DOWN09_RE" "$DBJOB9")"
    check 'ci.yml db job: exactly one step named "Migration test 09 downs"' test "$n_named09" = 1
    check 'ci.yml has a 09 downs step: exactly one db-job step runs bash supabase/tests/migrations/09_down.test.sh' \
      test "$(count_steps "$DOWN09_RE" "$DBJOB9")" = 1
    check 'ci.yml: no step outside the db job runs 09_down.test.sh (exactly one in the workflow)' \
      test "$(count_steps "$DOWN09_RE" "$CI")" = 1
    check 'ci.yml the step running 09_down.test.sh is the one named "Migration test 09 downs"' \
      bash -c '[ -n "$1" ] && grep -Eq "^ +(- )?name:[[:space:]]+Migration test 09 downs[[:space:]]*$" <<<"$1"' _ "$down09_step"
    check 'ci.yml 09 downs step tees into test-results/db-migrations-09.tap and checks ${PIPESTATUS[0]}' \
      bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE09_RE" "$down09_step"
    check 'ci.yml 09 downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
      bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down09_step"
    check 'ci.yml 09 downs step is not skipped by an if: (runs whenever the 08-B downs step passed)' \
      bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down09_step"
    d08b9_line="$(grep -En 'bash[[:space:]]+supabase/tests/migrations/08b_down\.test\.sh' "$DBJOB9" | head -n 1 | cut -d: -f1)"
    d09_line="$(grep -En "$DOWN09_RE" "$DBJOB9" | head -n 1 | cut -d: -f1)"
    check 'ci.yml 09 downs step comes after the 08-B downs step in the db job' \
      test "${d08b9_line:-0}" -gt 0 -a "${d09_line:-0}" -gt "${d08b9_line:-0}"
    mapfile -d $'\036' -t db9_steps < <(all_steps < "$DBJOB9")
    next09=''
    for i in "${!db9_steps[@]}"; do
      if grep -Eq "$DOWN09_RE" <<<"${db9_steps[$i]}"; then next09="${db9_steps[$((i + 1))]:-}"; break; fi
    done
    check 'ci.yml the step right after the 09 downs step is "Re-disable wp-* cron jobs after Migration test 09 downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 09 downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$next09" "$(step_name "$next09")" "$CRON_STEP_RE"
  fi

  echo "# 40. 09 S3: ci.yml db job converts the 09 downs TAP to JUnit"
  JUNIT09_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-09\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-09\.xml'
  junit9_step="$(steps_matching 'tap-junit' "$DBJOB9")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-09.tap -> junit-db-migrations-09.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT09_RE" "$junit9_step"
  check 'ci.yml the TAP to JUnit step with the 09 line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT09_RE" "$junit9_step"
fi

# ci.yml (10 step S4; 10 spec "Down scripts" Down test O-4 (a), AC-16; plan S4; owner OK Q-P1, 22 Dec 23:02) ------------
# New cases only; 1-40 unchanged except case 12 (Q-P1). `10_down` matches no older downs pattern (DOWN07_RE, DOWN07B_RE,
# DOWN08B_RE, DOWN09_RE, …), so cases 9-10, 13-14, 29-30, 32-33, 35-36 and 39-40 stay as they are; MIGTEST_RE counts it
# in case 12. No 10 fn file joins regression.yml here, so there is no hosted Deno case.
# 41. the db job has exactly one step named "Migration test 10 downs" and exactly one step (in the whole workflow)
#     running `bash supabase/tests/migrations/10_down.test.sh 2>&1 | tee test-results/db-migrations-10.tap;
#     test ${PIPESTATUS[0]} -eq 0`; they are the same step, after the 09 downs step's cron re-disable step, not skipped
#     by an if:, with no failure swallowing; the step right after it is "Re-disable wp-* cron jobs after Migration test
#     10 downs (local stack only; 05 A21b)" (its content is checked by case 12).
# 42. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-10.tap to
#     junit-db-migrations-10.xml.
echo "# 41. 10 S4: ci.yml db job runs the 10 downs migration test"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  DBJOB10="$(mktemp)"; trap 'rm -f "${DBJOB5:-}" "${DBJOB:-}" "${DBJOB6:-}" "${DBJOB7:-}" "${DBJOB7B:-}" "${DBJOB8B:-}" "${DBJOB9:-}" "$DBJOB10"' EXIT
  job_of "$CI" db > "$DBJOB10"
  DOWN10_RE='bash[[:space:]]+supabase/tests/migrations/10_down\.test\.sh'
  PIPE10_RE='bash[[:space:]]+supabase/tests/migrations/10_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-10\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  n_named10="$(grep -Ec '^ +(- )?name:[[:space:]]+Migration test 10 downs[[:space:]]*$' "$DBJOB10" || true)"
  if [ "$n_named10" = 0 ]; then
    bad 'regression-wiring: ci.yml db job has no "Migration test 10 downs" step'
  else
    down10_step="$(steps_matching "$DOWN10_RE" "$DBJOB10")"
    check 'ci.yml db job: exactly one step named "Migration test 10 downs"' test "$n_named10" = 1
    check 'ci.yml has a 10 downs step: exactly one db-job step runs bash supabase/tests/migrations/10_down.test.sh' \
      test "$(count_steps "$DOWN10_RE" "$DBJOB10")" = 1
    check 'ci.yml: no step outside the db job runs 10_down.test.sh (exactly one in the workflow)' \
      test "$(count_steps "$DOWN10_RE" "$CI")" = 1
    check 'ci.yml the step running 10_down.test.sh is the one named "Migration test 10 downs"' \
      bash -c '[ -n "$1" ] && grep -Eq "^ +(- )?name:[[:space:]]+Migration test 10 downs[[:space:]]*$" <<<"$1"' _ "$down10_step"
    check 'ci.yml 10 downs step tees into test-results/db-migrations-10.tap and checks ${PIPESTATUS[0]}' \
      bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE10_RE" "$down10_step"
    check 'ci.yml 10 downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
      bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down10_step"
    check 'ci.yml 10 downs step is not skipped by an if: (runs whenever the 09 downs step passed)' \
      bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down10_step"
    mapfile -d $'\036' -t db10_steps < <(all_steps < "$DBJOB10")
    prev10=''; next10=''
    for i in "${!db10_steps[@]}"; do
      if grep -Eq "$DOWN10_RE" <<<"${db10_steps[$i]}"; then
        [ "$i" -gt 0 ] && prev10="${db10_steps[$((i - 1))]}"
        next10="${db10_steps[$((i + 1))]:-}"
        break
      fi
    done
    check 'ci.yml the step right before the 10 downs step is "Re-disable wp-* cron jobs after Migration test 09 downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 09 downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$prev10" "$(step_name "$prev10")" "$CRON_STEP_RE"
    check 'ci.yml the step right after the 10 downs step is "Re-disable wp-* cron jobs after Migration test 10 downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 10 downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$next10" "$(step_name "$next10")" "$CRON_STEP_RE"
  fi

  echo "# 42. 10 S4: ci.yml db job converts the 10 downs TAP to JUnit"
  JUNIT10_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-10\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-10\.xml'
  junit10_step="$(steps_matching 'tap-junit' "$DBJOB10")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-10.tap -> junit-db-migrations-10.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT10_RE" "$junit10_step"
  check 'ci.yml the TAP to JUnit step with the 10 line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT10_RE" "$junit10_step"
fi

# ci.yml (12 step S8; 12 spec "Down test" §5, approved item 8; plan S8, 23 Dec) -----------------------------------------
# New cases only; 1-42 unchanged except case 12 (spec item 8). `12_down` matches no older downs pattern (DOWN07_RE,
# DOWN07B_RE, DOWN08B_RE, DOWN09_RE, DOWN10_RE, …), so cases 9-10, 13-14, 29-30, 32-33, 35-36, 39-40 and 41-42 stay as
# they are; MIGTEST_RE counts it in case 12. No 12 fn file joins regression.yml here, so there is no hosted Deno case.
# 43. the db job has exactly one step named "Migration test 12 downs" and exactly one step (in the whole workflow)
#     running `bash supabase/tests/migrations/12_down.test.sh 2>&1 | tee test-results/db-migrations-12.tap;
#     test ${PIPESTATUS[0]} -eq 0`; they are the same step, after the 10 downs step's cron re-disable step, not skipped
#     by an if:, with no failure swallowing; the step right after it is "Re-disable wp-* cron jobs after Migration test
#     12 downs (local stack only; 05 A21b)" (its content is checked by case 12).
# 44. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-12.tap to
#     junit-db-migrations-12.xml.
echo "# 43. 12 S8: ci.yml db job runs the 12 downs migration test"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  DBJOB12="$(mktemp)"; trap 'rm -f "${DBJOB5:-}" "${DBJOB:-}" "${DBJOB6:-}" "${DBJOB7:-}" "${DBJOB7B:-}" "${DBJOB8B:-}" "${DBJOB9:-}" "${DBJOB10:-}" "$DBJOB12"' EXIT
  job_of "$CI" db > "$DBJOB12"
  DOWN12_RE='bash[[:space:]]+supabase/tests/migrations/12_down\.test\.sh'
  PIPE12_RE='bash[[:space:]]+supabase/tests/migrations/12_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-12\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  n_named12="$(grep -Ec '^ +(- )?name:[[:space:]]+Migration test 12 downs[[:space:]]*$' "$DBJOB12" || true)"
  if [ "$n_named12" = 0 ]; then
    bad 'regression-wiring: ci.yml db job has no "Migration test 12 downs" step'
  else
    down12_step="$(steps_matching "$DOWN12_RE" "$DBJOB12")"
    check 'ci.yml db job: exactly one step named "Migration test 12 downs"' test "$n_named12" = 1
    check 'ci.yml has a 12 downs step: exactly one db-job step runs bash supabase/tests/migrations/12_down.test.sh' \
      test "$(count_steps "$DOWN12_RE" "$DBJOB12")" = 1
    check 'ci.yml: no step outside the db job runs 12_down.test.sh (exactly one in the workflow)' \
      test "$(count_steps "$DOWN12_RE" "$CI")" = 1
    check 'ci.yml the step running 12_down.test.sh is the one named "Migration test 12 downs"' \
      bash -c '[ -n "$1" ] && grep -Eq "^ +(- )?name:[[:space:]]+Migration test 12 downs[[:space:]]*$" <<<"$1"' _ "$down12_step"
    check 'ci.yml 12 downs step tees into test-results/db-migrations-12.tap and checks ${PIPESTATUS[0]}' \
      bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE12_RE" "$down12_step"
    check 'ci.yml 12 downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
      bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down12_step"
    check 'ci.yml 12 downs step is not skipped by an if: (runs whenever the 10 downs step passed)' \
      bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down12_step"
    mapfile -d $'\036' -t db12_steps < <(all_steps < "$DBJOB12")
    prev12=''; next12=''
    for i in "${!db12_steps[@]}"; do
      if grep -Eq "$DOWN12_RE" <<<"${db12_steps[$i]}"; then
        [ "$i" -gt 0 ] && prev12="${db12_steps[$((i - 1))]}"
        next12="${db12_steps[$((i + 1))]:-}"
        break
      fi
    done
    check 'ci.yml the step right before the 12 downs step is "Re-disable wp-* cron jobs after Migration test 10 downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 10 downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$prev12" "$(step_name "$prev12")" "$CRON_STEP_RE"
    check 'ci.yml the step right after the 12 downs step is "Re-disable wp-* cron jobs after Migration test 12 downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 12 downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$next12" "$(step_name "$next12")" "$CRON_STEP_RE"
  fi

  echo "# 44. 12 S8: ci.yml db job converts the 12 downs TAP to JUnit"
  JUNIT12_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-12\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-12\.xml'
  junit12_step="$(steps_matching 'tap-junit' "$DBJOB12")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-12.tap -> junit-db-migrations-12.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT12_RE" "$junit12_step"
  check 'ci.yml the TAP to JUnit step with the 12 line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT12_RE" "$junit12_step"
fi

# ci.yml (11 step A7; 11 spec "Down scripts", Test strategy §3 cases 1-5 and 7, AC-24/AC-25; plan A7 E-10, R-9) ---------
# New cases only; 1-42 unchanged except case 12 (R-9). `11_down` matches no older downs pattern (DOWN07_RE, DOWN07B_RE,
# DOWN08B_RE, DOWN09_RE, DOWN10_RE, …), so cases 9-10, 13-14, 29-30, 32-33, 35-36, 39-40 and 41-42 stay as they are;
# MIGTEST_RE counts it in case 12. Numbers 43-44 are 12's (merge order 10 -> 12 -> 11-A); 47 is 11's hosted Deno case
# (A10). The step right before the 11 downs step is checked as "a cron re-disable step after a migration test" (not by
# its exact name), and the 11 step must come after the 10 downs step, so 12's step landing between them needs no edit.
# 45. the db job has exactly one step named "Migration test 11 downs" and exactly one step (in the whole workflow)
#     running `bash supabase/tests/migrations/11_down.test.sh 2>&1 | tee test-results/db-migrations-11.tap;
#     test ${PIPESTATUS[0]} -eq 0`; they are the same step, after the 10 downs step, right after a cron re-disable
#     step, not skipped by an if:, with no failure swallowing; the step right after it is "Re-disable wp-* cron jobs
#     after Migration test 11 downs (local stack only; 05 A21b)" (its content is checked by case 12).
# 46. the db job's TAP to JUnit step (`if: always()`) converts test-results/db-migrations-11.tap to
#     junit-db-migrations-11.xml.
echo "# 45. 11 A7: ci.yml db job runs the 11 downs migration test"
if [ ! -f "$CI" ]; then
  bad 'ci.yml found'
else
  DBJOB11="$(mktemp)"; trap 'rm -f "${DBJOB5:-}" "${DBJOB:-}" "${DBJOB6:-}" "${DBJOB7:-}" "${DBJOB7B:-}" "${DBJOB8B:-}" "${DBJOB9:-}" "${DBJOB10:-}" "${DBJOB12:-}" "$DBJOB11"' EXIT
  job_of "$CI" db > "$DBJOB11"
  DOWN11_RE='bash[[:space:]]+supabase/tests/migrations/11_down\.test\.sh'
  PIPE11_RE='bash[[:space:]]+supabase/tests/migrations/11_down\.test\.sh[[:space:]]+2>&1[[:space:]]*\|[[:space:]]*tee[[:space:]]+test-results/db-migrations-11\.tap[[:space:]]*;[[:space:]]*test[[:space:]]+\$\{PIPESTATUS\[0\]\}[[:space:]]+-eq[[:space:]]+0'
  n_named11="$(grep -Ec '^ +(- )?name:[[:space:]]+Migration test 11 downs[[:space:]]*$' "$DBJOB11" || true)"
  if [ "$n_named11" = 0 ]; then
    bad 'regression-wiring: ci.yml db job has no "Migration test 11 downs" step'
  else
    down11_step="$(steps_matching "$DOWN11_RE" "$DBJOB11")"
    check 'ci.yml db job: exactly one step named "Migration test 11 downs"' test "$n_named11" = 1
    check 'ci.yml has a 11 downs step: exactly one db-job step runs bash supabase/tests/migrations/11_down.test.sh' \
      test "$(count_steps "$DOWN11_RE" "$DBJOB11")" = 1
    check 'ci.yml: no step outside the db job runs 11_down.test.sh (exactly one in the workflow)' \
      test "$(count_steps "$DOWN11_RE" "$CI")" = 1
    check 'ci.yml the step running 11_down.test.sh is the one named "Migration test 11 downs"' \
      bash -c '[ -n "$1" ] && grep -Eq "^ +(- )?name:[[:space:]]+Migration test 11 downs[[:space:]]*$" <<<"$1"' _ "$down11_step"
    check 'ci.yml 11 downs step tees into test-results/db-migrations-11.tap and checks ${PIPESTATUS[0]}' \
      bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$PIPE11_RE" "$down11_step"
    check 'ci.yml 11 downs step: no || true, || :, || exit 0, set +e or continue-on-error: true' \
      bash -c '[ -n "$2" ] && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$down11_step"
    check 'ci.yml 11 downs step is not skipped by an if: (runs whenever the earlier downs steps passed)' \
      bash -c '[ -n "$1" ] && ! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$down11_step"
    d10_11_line="$(grep -En 'bash[[:space:]]+supabase/tests/migrations/10_down\.test\.sh' "$DBJOB11" | head -n 1 | cut -d: -f1)"
    d11_line="$(grep -En "$DOWN11_RE" "$DBJOB11" | head -n 1 | cut -d: -f1)"
    check 'ci.yml 11 downs step comes after the 10 downs step in the db job' \
      test "${d10_11_line:-0}" -gt 0 -a "${d11_line:-0}" -gt "${d10_11_line:-0}"
    mapfile -d $'\036' -t db11_steps < <(all_steps < "$DBJOB11")
    prev11=''; next11=''
    for i in "${!db11_steps[@]}"; do
      if grep -Eq "$DOWN11_RE" <<<"${db11_steps[$i]}"; then
        [ "$i" -gt 0 ] && prev11="${db11_steps[$((i - 1))]}"
        next11="${db11_steps[$((i + 1))]:-}"
        break
      fi
    done
    check 'ci.yml the step right before the 11 downs step is a "Re-disable wp-* cron jobs after Migration test <n> downs (local stack only; 05 A21b)" step' \
      bash -c '[ -n "$1" ] && grep -Exq "Re-disable wp-\* cron jobs after Migration test [0-9]+[A-Z-]* downs \(local stack only; 05 A21b\)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$prev11" "$(step_name "$prev11")" "$CRON_STEP_RE"
    check 'ci.yml the step right after the 11 downs step is "Re-disable wp-* cron jobs after Migration test 11 downs (local stack only; 05 A21b)"' \
      bash -c '[ -n "$1" ] && grep -Fxq "Re-disable wp-* cron jobs after Migration test 11 downs (local stack only; 05 A21b)" <<<"$2" && grep -Eq "$3" <<<"$1"' \
      _ "$next11" "$(step_name "$next11")" "$CRON_STEP_RE"
  fi

  echo "# 46. 11 A7: ci.yml db job converts the 11 downs TAP to JUnit"
  JUNIT11_RE='tap-junit@[0-9.]+[[:space:]]+-i[[:space:]]+test-results/db-migrations-11\.tap[[:space:]]+-o[[:space:]]+test-results[[:space:]]+-n[[:space:]]+junit-db-migrations-11\.xml'
  junit11_step="$(steps_matching 'tap-junit' "$DBJOB11")"
  check 'ci.yml TAP to JUnit line: test-results/db-migrations-11.tap -> junit-db-migrations-11.xml (db job)' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2"' _ "$JUNIT11_RE" "$junit11_step"
  check 'ci.yml the TAP to JUnit step with the 11 line runs if: always()' \
    bash -c '[ -n "$2" ] && grep -Eq "$1" <<<"$2" && grep -Eq "^ +(- )?if: always\(\)" <<<"$2"' _ "$JUNIT11_RE" "$junit11_step"
fi

# regression.yml (11 step A10; 11 spec Test strategy §1 hosted column, C-9, O-1/O-2 (a); plan A10, A0 R-9) -----------------
# New case only; 1-46 unchanged. 47. regression.yml: the hosted Deno functions step (the one running
#     console-admin.test.ts) also runs supabase/tests/functions/queue-workflow.test.ts: not skipped on dev, gets the
#     service key, swallows nothing; queue-action.test.ts and queue-action-guest.test.ts stay in that step (their C-9
#     drain needs them on hosted dev). The file itself decides per target (dev: drain; staging: fresh centre, no drain;
#     prod: the step is skipped by `env.TARGET != 'prod'`).
echo "# 47. 11 A10: queue-workflow.test.ts joins the hosted Deno list"
deno_step47="$(steps_matching 'deno[[:space:]]+test.*supabase/tests/functions/console-admin\.test\.ts')"
check 'the hosted Deno functions step (the one running console-admin.test.ts) lists supabase/tests/functions/queue-workflow.test.ts' \
  bash -c '[ -n "$1" ] && grep -Eq "deno[[:space:]]+test[^#]*[[:space:]]supabase/tests/functions/queue-workflow\.test\.ts([[:space:]]|$)" <<<"$1"' _ "$deno_step47"
check 'that step (queue-workflow) is not skipped on dev, gets the service key and has no || true, || :, || exit 0, set +e or continue-on-error: true' \
  bash -c '[ -n "$2" ] && ! grep -Eq "^ +if:.*TARGET *(!= *.dev.|== *.(staging|prod).)" <<<"$2" && grep -Eq "^[[:space:]]+SUPABASE_SERVICE_ROLE_KEY:" <<<"$2" && ! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "$deno_step47"
check 'that step still lists queue-action.test.ts and queue-action-guest.test.ts and never the local-only queue-workflow-concurrency.test.ts' \
  bash -c '[ -n "$1" ] && grep -Eq "[[:space:]]supabase/tests/functions/queue-action\.test\.ts([[:space:]]|$)" <<<"$1" && grep -Eq "[[:space:]]supabase/tests/functions/queue-action-guest\.test\.ts([[:space:]]|$)" <<<"$1" && ! grep -q "queue-workflow-concurrency" <<<"$1"' _ "$deno_step47"
check 'regression.yml: exactly one step runs queue-workflow.test.ts' \
  test "$(count_steps 'supabase/tests/functions/queue-workflow\.test\.ts')" = 1

if [ "$fail" = 0 ]; then echo "regression-wiring: all cases pass"; else echo "regression-wiring: FAILURES"; fi
exit "$fail"
