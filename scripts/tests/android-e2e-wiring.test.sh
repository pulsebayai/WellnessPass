#!/usr/bin/env bash
# 04 step B10c (issue #44; plan A-47 as amended, D-52, P-11): static checks of the #44 diagnostics wiring in
# scripts/ci/android-e2e-run.sh, plus guards on .github/workflows/android-e2e.yml and apps/mobile/.maestro/.
# The run script observes and reports only; it never changes the job's outcome (exit = Maestro's code).
# Cases (one ok/FAIL line each; exit non-zero on any FAIL):
#   1. readiness wait before adb install; timeout warns, never exits — sys.boot_completed, dev.bootcomplete,
#      `pm path android`, device_provisioned polled in a loop (sleep 2, 180 s) before `adb install`; `wm dismiss-keyguard`;
#      `readiness: ok after`; `::warning title=#44 readiness::emulator not ready after 180 s`; no `exit` before install.
#   2. logcat stream and focus sampler start before maestro test — `adb logcat -G 16M`; a backgrounded
#      `adb logcat -v threadtime,UTC,year -b main,system,crash,events` → logcat-stream.txt; a backgrounded 5 s sampler
#      (`== <UTC ISO>`, dumpsys window mCurrentFocus|mFocusedApp, pidof com.pulsebay.wellnesspass) → focus.txt; both
#      before `maestro test`; never `uiautomator dump`.
#   3. maestro output timestamped and tee'd; rc from PIPESTATUS[0] — the maestro command is piped (prefix loop using
#      `date -u +%H:%M:%S`, inline or a helper) and `tee`d to maestro-console.txt; the next rc assignment is rc=${PIPESTATUS[0]};
#      no rc=$? anywhere.
#   4. screenshots newer than the stamp copied to $out/screenshots — a stamp is touched before maestro; after it a
#      find with -newer for *.png under $PWD (pruning node_modules and test-results) and $HOME/.maestro, copied to
#      $out/screenshots.
#   5. diag script called after maestro with the A-47 arguments — exactly one
#      `node scripts/ci/android-e2e-diag.ts --console $out/maestro-console.txt --logcat $out/logcat-stream.txt
#      --focus $out/focus.txt --debug $out/maestro --shots $out/screenshots --package com.pulsebay.wellnesspass`,
#      after rc is taken.
#   6. exits with Maestro rc, never drc — drc=$? taken after the diag call; `::warning title=#44 diag::diag script
#      exited`; the only `exit` after the maestro command is `exit "$rc"`, after the diag call, and it is the script's
#      last exit; never `exit $drc`; no `set -e`/errexit (a failing diag step must not end the script).
#   7. (guard) no am start / am force-stop / am crash / pm clear / runFlow in the run script (comment lines ignored).
#   8. (guard) android-e2e.yml emulator step has no ram-size.
#   9. (guard) no apps/mobile/.maestro/subflows/.
#  10. (guard) maestro test arguments unchanged — the five argument lines of the pre-B10c call, verbatim, plus (issue
#      #44 fix, owner approved 8 Dec) the sixth line `  -e SETTLE_URL="http://127.0.0.1:54390" \` right after the
#      SERVICE_ROLE_KEY line.
# Cases 1-6 are red on the test commit (no diagnostics yet); 7-10 are green on arrival.
# Issue #44 fix (sdlc/product/references/issue-44-fix-design.md, owner approved 8 Dec):
#  11. guard backgrounded after the logcat stream, before maestro, killed + waited — exactly one
#      `node scripts/ci/android-e2e-guard.ts --logcat $out/logcat-stream.txt --port 54390 --log $out/guard.txt
#      --package com.pulsebay.wellnesspass`, ending in `&`, its pid taken with `<var>=$!` on the next line; after the
#      maestro rc and before the diag call, a `kill` and a `wait` line both naming that variable.
#  12. diag call adds `--guard $out/guard.txt`.
#  13. scripts/ci/android-e2e-guard.ts (comment lines ignored) has exactly one `am start` and no `pm clear`,
#      `force-stop` or `am crash` (also matched when written as separate string arguments, e.g. 'am', 'start').
#  14. (guard) flows settle before launch — no flow under apps/mobile/.maestro has `clearState: true`; each of the 16
#      flows has, after its `---`, `- clearState`, then `- runScript: scripts/settle.js`, then `- launchApp`, in that
#      order, before the first `extendedWaitUntil`; apps/mobile/.maestro/scripts/settle.js exists.
# Cases 10-13 are red on the #44 test commit (no guard, no SETTLE_URL yet); 14 is green on arrival (settle.js is a
# no-op until the run script passes SETTLE_URL).
# Parsing: comment lines (first non-blank char `#`) are ignored; backslash continuations and trailing `|` are joined
# into logical lines (the first physical line number is kept). No secret is read or printed.
set -uo pipefail
export LC_ALL=C
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUN="$ROOT/scripts/ci/android-e2e-run.sh"
WF="$ROOT/.github/workflows/android-e2e.yml"
MAESTRO_DIR="$ROOT/apps/mobile/.maestro"
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1${2:+ — $2}"; fail=1; }

[ -f "$RUN" ] || { echo "FAIL android-e2e-run.sh not found"; echo "android-e2e-wiring: FAILURES"; exit 1; }

# Logical lines as "<first physical line no>\t<joined text>", comments dropped.
LOGICAL="$(awk '
  /^[[:space:]]*#/ { next }
  {
    line = $0
    if (cont == "") start = NR
    if (line ~ /\\[[:space:]]*$/) { sub(/\\[[:space:]]*$/, "", line); cont = cont line " "; next }
    if (line ~ /\|[[:space:]]*$/ && line !~ /\|\|[[:space:]]*$/) { cont = cont line " "; next }
    printf "%d\t%s\n", start, cont line
    cont = ""
  }
  END { if (cont != "") printf "%d\t%s\n", start, cont }
' "$RUN")"

# First logical line number matching ERE $1 (empty if none).
first_ln() { printf '%s\n' "$LOGICAL" | awk -F'\t' -v re="$1" '$2 ~ re { print $1; exit }'; }
# Last logical line number matching ERE $1.
last_ln()  { printf '%s\n' "$LOGICAL" | awk -F'\t' -v re="$1" '$2 ~ re { n = $1 } END { if (n != "") print n }'; }
# Logical lines with number in [$1, $2) (open end if $2 empty).
range() { printf '%s\n' "$LOGICAL" | awk -F'\t' -v a="$1" -v b="${2:-}" '$1 + 0 >= a + 0 && (b == "" || $1 + 0 < b + 0)'; }
has() { grep -Eq -- "$1"; }
lt() { [ -n "$1" ] && [ -n "$2" ] && [ "$1" -lt "$2" ]; }

INSTALL_LN="$(first_ln '(^|[[:space:];&|])adb install ')"
MAESTRO_LN="$(first_ln '(^|[[:space:];&|(])maestro test ')"
RC_LN="$(printf '%s\n' "$LOGICAL" | awk -F'\t' -v m="${MAESTRO_LN:-0}" '$1 + 0 > m + 0 && $2 ~ /(^|[[:space:];])rc=/ { print $1; exit }')"
DIAG_LN="$(first_ln 'node[[:space:]]+scripts/ci/android-e2e-diag\.ts')"

# ---- 1. readiness ------------------------------------------------------------------------------------------
c1() {
  local pre why=""
  [ -n "$INSTALL_LN" ] || { echo "no adb install line"; return 1; }
  pre="$(range 1 "$INSTALL_LN")"
  for pat in 'sys\.boot_completed' 'dev\.bootcomplete' 'pm path android' 'device_provisioned' \
             '(while|until|for)[[:space:]]' 'sleep[[:space:]]+2([^0-9]|$)' '180' 'wm dismiss-keyguard' \
             'readiness: ok after' '::warning title=#44 readiness::emulator not ready after 180 s'; do
    printf '%s\n' "$pre" | has "$pat" || why="$why [missing before adb install: $pat]"
  done
  printf '%s\n' "$pre" | cut -f2- | has '(^|[[:space:];&|(])exit([[:space:]]|;|$)' && why="$why [exit before adb install]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c1)"; then ok 'readiness wait before adb install; timeout warns, never exits'
else bad 'readiness wait before adb install; timeout warns, never exits' "$r"; fi

# ---- 2. logcat stream + focus sampler ----------------------------------------------------------------------
c2() {
  local pre why=""
  [ -n "$MAESTRO_LN" ] || { echo "no maestro test line"; return 1; }
  pre="$(range 1 "$MAESTRO_LN" | cut -f2-)"
  printf '%s\n' "$pre" | has 'adb logcat -G 16M' || why="$why [no adb logcat -G 16M]"
  printf '%s\n' "$pre" | grep -E 'adb logcat .*-v threadtime,UTC,year' | grep -E -- '-b main,system,crash,events' \
    | grep -E 'logcat-stream\.txt' | grep -Eq '&[[:space:]]*$' || why="$why [no backgrounded logcat stream to logcat-stream.txt]"
  for pat in 'dumpsys window' 'mCurrentFocus' 'mFocusedApp' 'pidof com\.pulsebay\.wellnesspass' 'focus\.txt' \
             'sleep[[:space:]]+5([^0-9]|$)' '== '; do
    printf '%s\n' "$pre" | has "$pat" || why="$why [focus sampler missing: $pat]"
  done
  [ "$(printf '%s\n' "$pre" | grep -Ec '(^|[^&])&[[:space:]]*$')" -ge 2 ] || why="$why [fewer than 2 background jobs before maestro]"
  grep -q 'uiautomator dump' "$RUN" && why="$why [uiautomator dump used]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c2)"; then ok 'logcat stream and focus sampler start before maestro test'
else bad 'logcat stream and focus sampler start before maestro test' "$r"; fi

# ---- 3. timestamped + tee'd; rc from PIPESTATUS[0] ---------------------------------------------------------
c3() {
  local blk why=""
  [ -n "$MAESTRO_LN" ] && [ -n "$RC_LN" ] || { echo "no maestro test line or no rc assignment after it"; return 1; }
  blk="$(range "$MAESTRO_LN" "$RC_LN" | cut -f2-)"
  printf '%s\n' "$blk" | has '\|' || why="$why [maestro output not piped]"
  printf '%s\n' "$LOGICAL" | cut -f2- | has 'date -u \+%H:%M:%S' || why="$why [no date -u +%H:%M:%S prefix]"
  printf '%s\n' "$blk" | has 'tee .*maestro-console\.txt' || why="$why [no tee to maestro-console.txt]"
  range "$RC_LN" "$((RC_LN + 1))" | cut -f2- | has '^[[:space:]]*rc="?\$\{PIPESTATUS\[0\]\}"?[[:space:]]*$' \
    || why="$why [rc not taken from PIPESTATUS[0]]"
  printf '%s\n' "$LOGICAL" | cut -f2- | has '(^|[^[:alnum:]_])rc=\$\?' && why="$why [rc=\$? still present]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c3)"; then ok "maestro output timestamped and tee'd; rc from PIPESTATUS[0]"
else bad "maestro output timestamped and tee'd; rc from PIPESTATUS[0]" "$r"; fi

# ---- 4. screenshots ----------------------------------------------------------------------------------------
c4() {
  local post why=""
  [ -n "$MAESTRO_LN" ] || { echo "no maestro test line"; return 1; }
  range 1 "$MAESTRO_LN" | cut -f2- | has '(^|[[:space:];])touch[[:space:]]' || why="$why [no stamp touched before maestro]"
  post="$(range "$((MAESTRO_LN + 1))" "" | cut -f2-)"
  printf '%s\n' "$post" | has 'find .*-newer' || why="$why [no find -newer after maestro]"
  printf '%s\n' "$post" | grep -E 'find .*-newer' | grep -Eq '\*\.png' || why="$why [find -newer not limited to *.png]"
  printf '%s\n' "$post" | grep -E '(-path|-name|prune)' | grep -Eq 'node_modules' || why="$why [node_modules not excluded]"
  printf '%s\n' "$post" | grep -E '(-path|-name|prune)' | grep -Eq '(test-results|\$\{?out\}?)' || why="$why [test-results not excluded]"
  printf '%s\n' "$post" | has '(\$HOME|\$\{HOME\})/\.maestro' || why="$why [\$HOME/.maestro not searched]"
  printf '%s\n' "$post" | has '\$\{?out\}?"?/screenshots' || why="$why [no copy to \$out/screenshots]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c4)"; then ok 'screenshots newer than the stamp copied to $out/screenshots'
else bad 'screenshots newer than the stamp copied to $out/screenshots' "$r"; fi

# ---- 5. diag call ------------------------------------------------------------------------------------------
c5() {
  local n line why=""
  n="$(printf '%s\n' "$LOGICAL" | cut -f2- | grep -Ec 'node[[:space:]]+scripts/ci/android-e2e-diag\.ts')"
  [ "$n" = 1 ] || { echo "diag call count = $n (want 1)"; return 1; }
  lt "${RC_LN:-}" "$DIAG_LN" || why="$why [diag call not after the maestro rc]"
  line="$(range "$DIAG_LN" "$((DIAG_LN + 1))" | cut -f2- | tr -d "\"'" | sed 's/\${out}/$out/g')"
  for a in '--console $out/maestro-console.txt' '--logcat $out/logcat-stream.txt' '--focus $out/focus.txt' \
           '--debug $out/maestro' '--shots $out/screenshots' '--package com.pulsebay.wellnesspass'; do
    printf ' %s \n' "$line" | grep -Fq -- " $a " || printf ' %s \n' "$line" | grep -Fq -- " $a;" || why="$why [missing: $a]"
  done
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c5)"; then ok 'diag script called after maestro with the A-47 arguments'
else bad 'diag script called after maestro with the A-47 arguments' "$r"; fi

# ---- 6. exit with rc, never drc ----------------------------------------------------------------------------
c6() {
  local post exits drc_ln why=""
  [ -n "$MAESTRO_LN" ] && [ -n "$DIAG_LN" ] || { echo "no maestro test line or no diag call"; return 1; }
  drc_ln="$(first_ln '(^|[[:space:];])drc=\$\?')"
  [ -n "$drc_ln" ] && [ "$drc_ln" -ge "$DIAG_LN" ] || why="$why [no drc=\$? at/after the diag call]"
  printf '%s\n' "$LOGICAL" | cut -f2- | has '::warning title=#44 diag::diag script exited' || why="$why [no #44 diag warning]"
  post="$(range "$((MAESTRO_LN + 1))" "")"
  exits="$(printf '%s\n' "$post" | cut -f2- | grep -Eo '(^|[[:space:];&|(])exit([[:space:]]+[^;&|)]*|[;)]|$)' | sed 's/^[[:space:];&|(]*//; s/[[:space:]]*$//')"
  [ "$(printf '%s\n' "$exits" | grep -c .)" = 1 ] && [ "$exits" = 'exit "$rc"' ] \
    || why="$why [exits after maestro: $(printf '%s' "$exits" | tr '\n' ',') (want only exit \"\$rc\")]"
  lt "$DIAG_LN" "$(last_ln '(^|[[:space:];&|(])exit([[:space:]]|;|$)')" || why="$why [last exit not after the diag call]"
  printf '%s\n' "$LOGICAL" | cut -f2- | has 'exit[[:space:]]+"?\$\{?drc' && why="$why [exits with drc]"
  printf '%s\n' "$LOGICAL" | cut -f2- | has '(^|[[:space:];])set[[:space:]]+(-[a-zA-Z]*e|-o[[:space:]]+errexit)' && why="$why [set -e/errexit]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c6)"; then ok 'exits with Maestro rc, never drc'
else bad 'exits with Maestro rc, never drc' "$r"; fi

# ---- 7. guard: no app start/stop/clear/relaunch ------------------------------------------------------------
if printf '%s\n' "$LOGICAL" | cut -f2- | grep -Eq '(^|[^[:alnum:]_])(am[[:space:]]+(start|force-stop|crash)|pm[[:space:]]+clear)([^[:alnum:]_-]|$)|runFlow'; then
  bad 'no am start / am force-stop / am crash / pm clear / runFlow in the run script'
else ok 'no am start / am force-stop / am crash / pm clear / runFlow in the run script'; fi

# ---- 8. guard: no ram-size ---------------------------------------------------------------------------------
if [ ! -f "$WF" ]; then bad 'android-e2e.yml emulator step has no ram-size' 'android-e2e.yml not found'
elif ! grep -q 'reactivecircus/android-emulator-runner' "$WF" || ! grep -q 'script: bash scripts/ci/android-e2e-run.sh' "$WF"; then
  bad 'android-e2e.yml emulator step has no ram-size' 'emulator step running the run script not found'
elif grep -q 'ram-size' "$WF"; then bad 'android-e2e.yml emulator step has no ram-size'
else ok 'android-e2e.yml emulator step has no ram-size'; fi

# ---- 9. guard: no subflows ---------------------------------------------------------------------------------
if [ ! -d "$MAESTRO_DIR" ]; then bad 'no apps/mobile/.maestro/subflows/' '.maestro not found'
elif [ -e "$MAESTRO_DIR/subflows" ]; then bad 'no apps/mobile/.maestro/subflows/'
else ok 'no apps/mobile/.maestro/subflows/'; fi

# ---- 10. guard: maestro test arguments unchanged -----------------------------------------------------------
c10() {
  local start n nxt
  [ "$(grep -Ec '(^|[[:space:];&|(])maestro test ' "$RUN")" = 1 ] || { echo "maestro test call count != 1"; return 1; }
  start="$(grep -n '(^|[[:space:];&|(])maestro test ' -E "$RUN" | cut -d: -f1)"
  sed -n "${start}p" "$RUN" | grep -Eq '^maestro test apps/mobile/\.maestro \\$' || { echo "first line changed"; return 1; }
  n=1
  while IFS= read -r want; do
    got="$(sed -n "$((start + n))p" "$RUN")"
    [ "$got" = "$want" ] || {
      case "$want" in *SETTLE_URL*) echo "SETTLE_URL missing or changed (argument line $n)" ;; *) echo "argument line $n changed" ;; esac
      return 1
    }
    n=$((n + 1))
  done <<'EOF'
  -e FIXTURE_PIN="${FIXTURE_PIN}" \
  -e SUPABASE_URL="${SUPABASE_URL:-}" \
  -e SERVICE_ROLE_KEY="${SUPABASE_SERVICE_ROLE_KEY:-}" \
  -e SETTLE_URL="http://127.0.0.1:54390" \
  --format junit --output "$out/junit-android-e2e.xml" \
EOF
  got="$(sed -n "$((start + 6))p" "$RUN")"
  case "$got" in
    '  --debug-output "$out/maestro"'*) ;;
    *) echo "argument line 6 changed"; return 1 ;;
  esac
  rest="${got#  --debug-output \"\$out/maestro\"}"
  printf '%s' "$rest" | grep -Eq -- '(^|[[:space:]])-' && { echo "new argument on line 6"; return 1; }
  if printf '%s' "$rest" | grep -Eq '\\[[:space:]]*$'; then
    nxt="$(sed -n "$((start + 7))p" "$RUN" | sed 's/^[[:space:]]*//')"
    case "$nxt" in '|'*|'2>&1'*) ;; *) echo "line after the arguments is not a pipe"; return 1 ;; esac
  fi
}
if r="$(c10)"; then ok 'maestro test arguments unchanged'
else bad 'maestro test arguments unchanged' "$r"; fi

# ---- Issue #44 fix --------------------------------------------------------------------------------------------
GUARD="$ROOT/scripts/ci/android-e2e-guard.ts"
GUARD_LN="$(first_ln 'node[[:space:]]+scripts/ci/android-e2e-guard\.ts')"
# Normalised logical line $1: quotes dropped, ${out} → $out.
norm_line() { range "$1" "$(($1 + 1))" | cut -f2- | tr -d "\"'" | sed 's/\${out}/$out/g'; }
has_arg() { printf ' %s \n' "$1" | grep -Fq -- " $2 " || printf ' %s \n' "$1" | grep -Fq -- " $2;"; }

# ---- 11. guard backgrounded after the logcat stream, before maestro; killed + waited ---------------------------
c11() {
  local n line logcat_ln nxt var why=""
  n="$(printf '%s\n' "$LOGICAL" | cut -f2- | grep -Ec 'node[[:space:]]+scripts/ci/android-e2e-guard\.ts')"
  [ "$n" = 1 ] || { echo "guard not started (node scripts/ci/android-e2e-guard.ts call count = $n, want 1)"; return 1; }
  logcat_ln="$(first_ln 'adb logcat .*-v threadtime')"
  lt "${logcat_ln:-}" "$GUARD_LN" || why="$why [guard not after the logcat stream]"
  lt "$GUARD_LN" "${MAESTRO_LN:-}" || why="$why [guard not before maestro test]"
  line="$(norm_line "$GUARD_LN")"
  for a in '--logcat $out/logcat-stream.txt' '--port 54390' '--log $out/guard.txt' '--package com.pulsebay.wellnesspass'; do
    has_arg "${line%&*}" "$a" || why="$why [missing: $a]"
  done
  printf '%s\n' "$line" | grep -Eq '[^&]&[[:space:]]*$' || why="$why [guard not backgrounded]"
  nxt="$(printf '%s\n' "$LOGICAL" | awk -F'\t' -v g="$GUARD_LN" '$1 + 0 > g + 0 { print $2; exit }')"
  var="$(printf '%s\n' "$nxt" | sed -nE 's/^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=\$!.*$/\1/p')"
  if [ -z "$var" ]; then
    why="$why [no <var>=\$! right after the guard]"
  elif [ -z "${RC_LN:-}" ] || [ -z "$DIAG_LN" ]; then
    why="$why [no maestro rc or no diag call]"
  else
    range "$((RC_LN + 1))" "$DIAG_LN" | cut -f2- | grep -E '(^|[[:space:];&|])kill[[:space:]]' \
      | grep -Eq "\\\$\\{?$var\\}?([^A-Za-z0-9_]|\$)" || why="$why [guard (\$$var) not killed between the maestro rc and the diag call]"
    range "$((RC_LN + 1))" "$DIAG_LN" | cut -f2- | grep -E '(^|[[:space:];&|])wait[[:space:]]' \
      | grep -Eq "\\\$\\{?$var\\}?([^A-Za-z0-9_]|\$)" || why="$why [guard (\$$var) not waited between the maestro rc and the diag call]"
  fi
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c11)"; then ok 'guard backgrounded after the logcat stream, before maestro; killed and waited'
else bad 'guard backgrounded after the logcat stream, before maestro; killed and waited' "$r"; fi

# ---- 12. diag call adds --guard ---------------------------------------------------------------------------------
c12() {
  [ -n "$DIAG_LN" ] || { echo "no diag call"; return 1; }
  has_arg "$(norm_line "$DIAG_LN")" '--guard $out/guard.txt' || { echo "diag call has no --guard \$out/guard.txt"; return 1; }
}
if r="$(c12)"; then ok 'diag call adds --guard $out/guard.txt'
else bad 'diag call adds --guard $out/guard.txt' "$r"; fi

# ---- 13. guard script: exactly one am start; no pm clear / force-stop / am crash --------------------------------
c13() {
  local code n q why=""
  [ -f "$GUARD" ] || { echo "guard not found (scripts/ci/android-e2e-guard.ts)"; return 1; }
  code="$(grep -Ev '^[[:space:]]*(//|/\*|\*)' "$GUARD")"
  q="[\"'\`]?"
  n="$(printf '%s\n' "$code" | grep -Eo "(^|[^[:alnum:]_])am$q[[:space:],]+${q}start([^[:alnum:]_-]|\$)" | grep -c .)"
  [ "$n" = 1 ] || why="$why [am start count = $n (want 1)]"
  printf '%s\n' "$code" | grep -Eq "(^|[^[:alnum:]_])pm$q[[:space:],]+${q}clear" && why="$why [pm clear]"
  printf '%s\n' "$code" | grep -Eq 'force-stop' && why="$why [force-stop]"
  printf '%s\n' "$code" | grep -Eq "(^|[^[:alnum:]_])am$q[[:space:],]+${q}crash" && why="$why [am crash]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c13)"; then ok 'guard script has exactly one am start and no pm clear / force-stop / am crash'
else bad 'guard script has exactly one am start and no pm clear / force-stop / am crash' "$r"; fi

# ---- 14. guard: flows settle before launch ----------------------------------------------------------------------
FLOWS="access-changed checkin-permission checkin-recovery checkin-refusals checkin member-wallet-offline
member-wallet-states member-wallet offline pin-change session-restore signin-member signin-staff
staff-checkin-member-view staff-member-view staff-multi-center"
# First line number > $2 in file $1 matching ERE $3.
ln_after() { awk -v s="$2" -v re="$3" 'NR > s + 0 && $0 ~ re { print NR; exit }' "$1"; }
c14() {
  local f file sep cs rs la ew hits count=0 why=""
  [ -f "$MAESTRO_DIR/scripts/settle.js" ] || why="$why [apps/mobile/.maestro/scripts/settle.js missing]"
  hits="$(grep -El 'clearState:[[:space:]]*true' "$MAESTRO_DIR"/*.yaml 2>/dev/null | xargs -r -n1 basename | tr '\n' ' ')"
  [ -z "$hits" ] || why="$why [clearState: true in: $hits]"
  for f in $FLOWS; do
    count=$((count + 1))
    file="$MAESTRO_DIR/$f.yaml"
    [ -f "$file" ] || { why="$why [$f.yaml missing]"; continue; }
    sep="$(grep -n '^---[[:space:]]*$' "$file" | head -1 | cut -d: -f1)"
    [ -n "$sep" ] || { why="$why [$f: no ---]"; continue; }
    cs="$(ln_after "$file" "$sep" '^- clearState[[:space:]]*$')"
    rs="$(ln_after "$file" "$sep" '^- runScript:[[:space:]]*(\{[[:space:]]*file:[[:space:]]*)?scripts/settle\.js')"
    la="$(ln_after "$file" "$sep" '^- launchApp')"
    ew="$(ln_after "$file" "$sep" '^- extendedWaitUntil')"
    lt "$cs" "$rs" && lt "$rs" "$la" && lt "$la" "$ew" \
      || why="$why [$f: clearState=${cs:-none} settle=${rs:-none} launchApp=${la:-none} extendedWaitUntil=${ew:-none}]"
  done
  [ "$count" = 16 ] || why="$why [flow list has $count entries, want 16]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c14)"; then ok 'flows: clearState → runScript settle.js → launchApp before the first extendedWaitUntil'
else bad 'flows: clearState → runScript settle.js → launchApp before the first extendedWaitUntil' "$r"; fi

if [ "$fail" -ne 0 ]; then echo "android-e2e-wiring: FAILURES"; exit 1; fi
echo "android-e2e-wiring: all ok"
