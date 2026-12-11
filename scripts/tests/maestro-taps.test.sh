#!/usr/bin/env bash
# 05 B8 — static tap count for the staff queue Maestro flows (AC-33, UX-AC-3; intent metric 1; spec Test strategy §5,
# UX §2d). Green on arrival (Owner decision 4): it reads the tester's own flows and fails if a later edit adds a tap,
# removes a wait or changes what is tapped. No device, no network, no secret.
#   1. staff-queue.yaml: exactly one `# taps:start` and one `# taps:end` (start first); between them exactly 6 `tapOn`,
#      in this order: queue-action-tea-${output.token} ×3, queue-tab-shake, queue-action-shake-${output.token} ×2
#      (5 state changes + 1 counter switch); the flow prints "taps per visit: 5 staff + 1 switch" (evalScript).
#   2. member-done-tea.yaml: same markers; exactly 5 `tapOn`: queue-action-tea ×2, queue-tab-shake,
#      queue-action-shake ×2 (4 state changes + 1 switch); the member's tea_done is a runScript of scripts/queue.js
#      (0 staff taps) between the markers, and the wait for the poll after it is ≤ 6000 ms.
#   3. staff-cancel-refund.yaml (designer B8, optional, taken): same markers; exactly 5 `tapOn` (cancel + refund, UX §2d):
#      queue-more-tea-${output.v1Token}, "Cancel visit…", "Member left", the Refund checkbox, "Cancel visit and refund
#      1 credit".
#   4. In each of the three flows, between the markers: every `tapOn` is followed (next command, comments ignored)
#      by `extendedWaitUntil`, so each state change is one tap + a wait and no target is tapped twice without a wait.
#   5. queue.js: localhost guard (same regex as checkin.js) before any network use; no `console.log`; no thrown
#      message contains a response body (`.body`) (04 M-4).
#   6. The five new 05 flows settle before launch like the 04 flows (android-e2e-wiring case 14 covers the 16 older
#      ones): after `---`, `- clearState`, `- runScript: scripts/settle.js`, `- launchApp`, before the first
#      `extendedWaitUntil`.
# Parsing: a "command" is a line starting with `- ` at column 0 after the `---` separator; comment lines are skipped.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
M="$ROOT/apps/mobile/.maestro"
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1${2:+ — $2}"; fail=1; }

# Commands between the markers of $1, one per line: "<line no>\t<command text incl. inline map>".
between() {
  awk '
    /^# taps:start[[:space:]]*$/ { s++; on = 1; next }
    /^# taps:end[[:space:]]*$/   { e++; on = 0; next }
    on && /^- / { printf "%d\t%s\n", NR, $0 }
    END { if (s != 1 || e != 1) print "MARKERS\t" s + 0 " start / " e + 0 " end" }
  ' "$1"
}
# The tapOn targets between the markers, in order (id value or quoted text).
targets() {
  between "$1" | awk -F'\t' '$2 ~ /^- tapOn:/ {
    t = $2; sub(/^- tapOn:[[:space:]]*/, "", t)
    if (match(t, /id: *"[^"]*"/)) { t = substr(t, RSTART, RLENGTH); sub(/^id: *"/, "", t); sub(/"$/, "", t); print "id:" t }
    else { gsub(/^"|"[[:space:]]*$/, "", t); print "text:" t }
  }'
}
markers_ok() {
  local s e
  s="$(grep -n '^# taps:start[[:space:]]*$' "$1" | cut -d: -f1)"
  e="$(grep -n '^# taps:end[[:space:]]*$' "$1" | cut -d: -f1)"
  [ "$(printf '%s\n' "$s" | grep -c .)" = 1 ] && [ "$(printf '%s\n' "$e" | grep -c .)" = 1 ] && [ "$s" -lt "$e" ]
}
# Every tapOn between the markers is followed by extendedWaitUntil (next command).
waits_ok() {
  between "$1" | awk -F'\t' '
    prev_tap && $2 !~ /^- extendedWaitUntil:/ { print "line " prevln ": tapOn not followed by extendedWaitUntil (next: line " $1 ")"; bad = 1 }
    { prev_tap = ($2 ~ /^- tapOn:/); prevln = $1 }
    END { if (prev_tap) { print "line " prevln ": last tapOn has no wait before taps:end"; bad = 1 } exit bad }
  '
}
check_flow() { # $1 name, $2 file, $3 expected targets (newline-separated)
  local name="$1" file="$2" want="$3" got n
  if [ ! -f "$file" ]; then bad "$name: markers, tap count and targets" "$(basename "$file") missing"; return; fi
  if ! markers_ok "$file"; then bad "$name: markers, tap count and targets" "need exactly one # taps:start before one # taps:end"; return; fi
  got="$(targets "$file")"
  n="$(printf '%s\n' "$got" | grep -c .)"
  local wn; wn="$(printf '%s\n' "$want" | grep -c .)"
  if [ "$got" = "$want" ]; then ok "$name: exactly $wn tapOn between the markers, targets in order"
  else bad "$name: exactly $wn tapOn between the markers, targets in order" "got $n: $(printf '%s' "$got" | tr '\n' '|')"; fi
  local r
  if r="$(waits_ok "$file")"; then ok "$name: every tapOn is followed by extendedWaitUntil"
  else bad "$name: every tapOn is followed by extendedWaitUntil" "$r"; fi
}

TEA='id:queue-action-tea-${output.token}'
SHAKE='id:queue-action-shake-${output.token}'
TAB='id:queue-tab-shake'

# 1.
check_flow 'staff-queue' "$M/staff-queue.yaml" "$(printf '%s\n' "$TEA" "$TEA" "$TEA" "$TAB" "$SHAKE" "$SHAKE")"
if grep -Eq "^- evalScript: \"?.*console\.log\('taps per visit: 5 staff \+ 1 switch'\)" "$M/staff-queue.yaml" 2>/dev/null; then
  ok 'staff-queue: prints "taps per visit: 5 staff + 1 switch"'
else bad 'staff-queue: prints "taps per visit: 5 staff + 1 switch"'; fi

# 2.
check_flow 'member-done-tea' "$M/member-done-tea.yaml" "$(printf '%s\n' "$TEA" "$TEA" "$TAB" "$SHAKE" "$SHAKE")"
c2() {
  local f="$M/member-done-tea.yaml" b ln to
  [ -f "$f" ] || { echo "missing"; return 1; }
  b="$(between "$f")"
  ln="$(printf '%s\n' "$b" | awk -F'\t' '$2 ~ /^- runScript:.*scripts\/queue\.js.*ACTION: *tea_done/ { print $1; exit }')"
  [ -n "$ln" ] || { echo "no queue.js tea_done runScript between the markers"; return 1; }
  # The first extendedWaitUntil after the tea_done line, and its timeout.
  to="$(awk -v s="$ln" 'NR > s && /^- extendedWaitUntil:/ { w = 1; next } w && /^[[:space:]]+timeout:/ { gsub(/[^0-9]/, ""); print; exit }' "$f")"
  [ -n "$to" ] && [ "$to" -le 6000 ] || { echo "poll wait after tea_done is '${to:-none}' ms (want ≤ 6000)"; return 1; }
}
if r="$(c2)"; then ok 'member-done-tea: member tea_done by script between the markers, poll wait ≤ 6000 ms'
else bad 'member-done-tea: member tea_done by script between the markers, poll wait ≤ 6000 ms' "$r"; fi

# 3.
check_flow 'staff-cancel-refund' "$M/staff-cancel-refund.yaml" "$(printf '%s\n' \
  'id:queue-more-tea-${output.v1Token}' 'text:Cancel visit…' 'text:Member left' 'text:Refund 1 shake credit to .+' \
  'text:Cancel visit and refund 1 credit')"

# 5.
c5() {
  local f="$M/scripts/queue.js" why="" guard first
  [ -f "$f" ] || { echo "missing"; return 1; }
  guard="$(grep -n 'test(SUPABASE_URL)' "$f" | head -1 | cut -d: -f1)"
  grep -Fq '/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(SUPABASE_URL)' "$f" || why="$why [no localhost guard]"
  first="$(grep -nE 'http\.(get|post|request)\(' "$f" | head -1 | cut -d: -f1)"
  [ -n "$guard" ] && [ -n "$first" ] && [ "$guard" -lt "$first" ] || why="$why [guard not before the first http call]"
  grep -Eq '^[^/]*console\.log' "$f" && why="$why [console.log]"
  grep -E 'throw new Error\(' "$f" | grep -Eq '\.body\b' && why="$why [a thrown message holds a response body]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c5)"; then ok 'queue.js: localhost guard first, prints nothing, no response body in errors'
else bad 'queue.js: localhost guard first, prints nothing, no response body in errors' "$r"; fi

# 6.
ln_after() { awk -v s="$2" -v re="$3" 'NR > s + 0 && $0 ~ re { print NR; exit }' "$1"; }
c6() {
  local f file sep cs rs la ew why=""
  for f in staff-queue member-done-tea staff-counter-switch staff-cancel-refund staff-center-chooser; do
    file="$M/$f.yaml"
    [ -f "$file" ] || { why="$why [$f.yaml missing]"; continue; }
    sep="$(grep -n '^---[[:space:]]*$' "$file" | head -1 | cut -d: -f1)"
    [ -n "$sep" ] || { why="$why [$f: no ---]"; continue; }
    cs="$(ln_after "$file" "$sep" '^- clearState[[:space:]]*$')"
    rs="$(ln_after "$file" "$sep" '^- runScript:[[:space:]]*scripts/settle\.js')"
    la="$(ln_after "$file" "$sep" '^- launchApp')"
    ew="$(ln_after "$file" "$sep" '^- extendedWaitUntil')"
    { [ -n "$cs" ] && [ -n "$rs" ] && [ -n "$la" ] && [ -n "$ew" ] && [ "$cs" -lt "$rs" ] && [ "$rs" -lt "$la" ] && [ "$la" -lt "$ew" ]; } \
      || why="$why [$f: clearState=${cs:-none} settle=${rs:-none} launchApp=${la:-none} extendedWaitUntil=${ew:-none}]"
  done
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c6)"; then ok '05 flows: clearState → settle.js → launchApp before the first extendedWaitUntil'
else bad '05 flows: clearState → settle.js → launchApp before the first extendedWaitUntil' "$r"; fi

if [ "$fail" -ne 0 ]; then echo "maestro-taps: FAILURES"; exit 1; fi
echo "maestro-taps: all ok"
