#!/usr/bin/env bash
# 05 B8 — static tap count for the staff queue Maestro flows (AC-33, UX-AC-3; intent metric 1; spec Test strategy §5,
# UX §2d). Green on arrival (Owner decision 4): it reads the tester's own flows and fails if a later edit adds a tap,
# removes a wait or changes what is tapped. No device, no network, no secret.
#   1. staff-queue.yaml (11 B7, E-17, UX-AC-5; spec Test strategy §5): exactly one `# taps:start` and one `# taps:end`
#      (start first); between them exactly 9 `tapOn`, in this order: queue-action-tea-${output.token} ×3 (Start
#      preparing, Mark ready, Mark served), queue-tab-postserve, postserve-action-${output.token} (Tea done),
#      queue-tab-shake, queue-action-shake-${output.token} ×3 (7 state changes + 2 tab switches); the flow prints
#      "taps per visit: 7 staff + 2 switch" (evalScript).
#   2. member-done-tea.yaml (11 B7, E-17, UX-AC-4): same markers; exactly 7 `tapOn`: queue-action-tea ×3,
#      queue-tab-shake, queue-action-shake ×3 (6 state changes + 1 switch); the flow prints "taps per visit: 6 staff
#      + 1 switch"; the member's tea_done is a runScript of scripts/queue.js (0 staff taps) between the markers, and
#      the first wait after it is the poll on the Post-serve tab badge (`queue-tab-postserve`, "Post-serve, 0 …"),
#      ≤ 6000 ms.
#   2b. (11 B7, ux §2b: a served tea leaves the Tea tab for Post-serve) In staff-queue.yaml and member-done-tea.yaml
#      no command waits for or asserts "Tea done" on a Tea-tab primary (`queue-action-tea-…`), and after the tea's
#      Mark served tap the next command waits for its Tea card to leave (`notVisible` `queue-card-tea-${output.token}`).
#   3. staff-cancel-refund.yaml (designer B8, optional, taken; 11 E-17: unchanged): same markers; exactly 5 `tapOn` (cancel + refund, UX §2d):
#      queue-more-tea-${output.v1Token}, "Cancel visit…", "Member left", the Refund checkbox, "Cancel visit and refund
#      1 credit".
#   4. In each of the three flows, between the markers: every `tapOn` is followed (next command, comments ignored)
#      by `extendedWaitUntil`, so each state change is one tap + a wait and no target is tapped twice without a wait.
#   5. queue.js: localhost guard (same regex as checkin.js) before any network use; no `console.log`; no thrown
#      message contains a response body (`.body`) (04 M-4).
#   6. The five new 05 flows settle before launch like the 04 flows (android-e2e-wiring case 14 covers the 16 older
#      ones): after `---`, `- clearState`, `- runScript: scripts/settle.js`, `- launchApp`, before the first
#      `extendedWaitUntil`.
# 07-B B10b (spec-07b UX §B3, UX-AC-B4, B12, B13; Test strategy §8; intent metric 5), appended, cases 1–6 untouched:
#   7. staff-guest.yaml: exactly one marker pair; between them exactly 6 `tapOn`, in this order: queue-add-guest,
#      "Ginger", "Hot", "Vanilla", guest-submit, guest-done — 3 by id outside the drink choices + the 3 drink tiles by
#      text (T-B3: two fixture temperatures, nothing preselected).
#   8. staff-guest.yaml and staff-guest-cancel.yaml: every `tapOn` from the sign-in tap (`signin-button`) to the end of
#      the flow is followed (next command) by `extendedWaitUntil` (the 5 serve taps, the tab switch and the cancel taps
#      included); both settle before launch (`- clearState` → `- runScript: scripts/settle.js` → `- launchApp` before
#      the first `extendedWaitUntil`, after `---`); queue.js end_guests in onFlowStart and onFlowComplete.
#   9. queue.js guest actions last_guest / expect_guest / end_guests: each branch exists after the localhost guard (and
#      after the first http call's guard line), its first statement is `guestCenterId()` (E2E Center only), the guest
#      center constant is 'e2e-center'; end_guests cancels with `p_refund: false` and never `p_refund: true`; the file
#      has no `console.log` and no thrown message holds a response body.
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
PSTAB='id:queue-tab-postserve'
PSDONE='id:postserve-action-${output.token}'

# 1. (11 B7, E-17: 8 → 9)
check_flow 'staff-queue' "$M/staff-queue.yaml" "$(printf '%s\n' "$TEA" "$TEA" "$TEA" "$PSTAB" "$PSDONE" "$TAB" "$SHAKE" "$SHAKE" "$SHAKE")"
if grep -Eq "^- evalScript: \"?.*console\.log\('taps per visit: 7 staff \+ 2 switch'\)" "$M/staff-queue.yaml" 2>/dev/null; then
  ok 'staff-queue: prints "taps per visit: 7 staff + 2 switch"'
else bad 'staff-queue: prints "taps per visit: 7 staff + 2 switch"'; fi

# 2. (11 B7, E-17: 7 taps)
check_flow 'member-done-tea' "$M/member-done-tea.yaml" "$(printf '%s\n' "$TEA" "$TEA" "$TEA" "$TAB" "$SHAKE" "$SHAKE" "$SHAKE")"
if grep -Eq "^- evalScript: \"?.*console\.log\('taps per visit: 6 staff \+ 1 switch" "$M/member-done-tea.yaml" 2>/dev/null; then
  ok 'member-done-tea: prints "taps per visit: 6 staff + 1 switch"'
else bad 'member-done-tea: prints "taps per visit: 6 staff + 1 switch"'; fi
c2() {
  local f="$M/member-done-tea.yaml" b ln to
  [ -f "$f" ] || { echo "missing"; return 1; }
  b="$(between "$f")"
  ln="$(printf '%s\n' "$b" | awk -F'\t' '$2 ~ /^- runScript:.*scripts\/queue\.js.*ACTION: *tea_done/ { print $1; exit }')"
  [ -n "$ln" ] || { echo "no queue.js tea_done runScript between the markers"; return 1; }
  # The first extendedWaitUntil after the tea_done line, and its timeout.
  to="$(awk -v s="$ln" 'NR > s && /^- extendedWaitUntil:/ { w = 1; next } w && /^[[:space:]]+timeout:/ { gsub(/[^0-9]/, ""); print; exit }' "$f")"
  [ -n "$to" ] && [ "$to" -le 6000 ] || { echo "poll wait after tea_done is '${to:-none}' ms (want ≤ 6000)"; return 1; }
  # 11 B7: that first wait is on the Post-serve tab badge reaching 0 (the served tea is on Post-serve, not on Tea).
  awk -v s="$ln" 'NR > s && /^- extendedWaitUntil:/ { w = 1; next } w { print; if (/timeout:/) exit }' "$f" \
    | grep -Eq 'visible: *\{ *id: *"queue-tab-postserve", *text: *"Post-serve, 0 ' \
    || { echo "first wait after tea_done is not the Post-serve badge \"Post-serve, 0 …\""; return 1; }
}
if r="$(c2)"; then ok 'member-done-tea: member tea_done by script between the markers, poll wait on the Post-serve badge ≤ 6000 ms'
else bad 'member-done-tea: member tea_done by script between the markers, poll wait on the Post-serve badge ≤ 6000 ms' "$r"; fi

# 2b. (11 B7, ux §2b)
c2b() {
  local fl file why="" served nxt
  for fl in staff-queue member-done-tea; do
    file="$M/$fl.yaml"
    [ -f "$file" ] || { why="$why [$fl.yaml missing]"; continue; }
    grep -Eq 'id: *"queue-action-tea-[^"]*", *text: *"Tea done' "$file" && why="$why [$fl: Tea done on a Tea-tab primary]"
    # The wait for the tea's "Mark served", the first tea tapOn after it (the Mark served tap), then the next command:
    # a wait whose block holds `notVisible: { id: "queue-card-tea-${output.token}" }`.
    served="$(grep -nE 'visible: *\{ *id: *"queue-action-tea-\$\{output\.token\}", *text: *"Mark served, token' "$file" | head -1 | cut -d: -f1)"
    [ -n "$served" ] || { why="$why [$fl: no wait for the tea's Mark served]"; continue; }
    nxt="$(awk -v s="$served" -v tap='- tapOn: { id: "queue-action-tea-${output.token}" }' '
      NR > s && !t && $0 == tap { t = 1; next }
      t && !w && /^- / { if ($0 != "- extendedWaitUntil:") { print "NOWAIT"; exit } w = 1; next }
      w && /^- / { exit }
      w { print }
      END { if (!t) print "NOTAP" }
    ' "$file")"
    printf '%s\n' "$nxt" | grep -Eq 'notVisible: *\{ *id: *"queue-card-tea-\$\{output\.token\}" *\}' \
      || why="$why [$fl: the tea's Mark served tap is not followed by a wait for its Tea card to leave]"
  done
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c2b)"; then ok 'staff-queue + member-done-tea: no Tea done on the Tea tab; the served tea leaves the Tea tab'
else bad 'staff-queue + member-done-tea: no Tea done on the Tea tab; the served tea leaves the Tea tab' "$r"; fi

# 3.
check_flow 'staff-cancel-refund' "$M/staff-cancel-refund.yaml" "$(printf '%s\n' \
  'id:queue-more-tea-${output.v1Token}' 'text:Cancel visit…' 'text:Member left' 'text:Refund 1 credit to .+' \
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

# 7. (07-B B10b)
c7() {
  local f="$M/staff-guest.yaml" got want ids texts
  [ -f "$f" ] || { echo "staff-guest.yaml missing"; return 1; }
  markers_ok "$f" || { echo "need exactly one # taps:start before one # taps:end"; return 1; }
  got="$(targets "$f")"
  want="$(printf '%s\n' 'id:queue-add-guest' 'text:Ginger' 'text:Hot' 'text:Vanilla' 'id:guest-submit' 'id:guest-done')"
  [ "$got" = "$want" ] || { echo "got $(printf '%s\n' "$got" | grep -c .): $(printf '%s' "$got" | tr '\n' '|')"; return 1; }
  ids="$(printf '%s\n' "$got" | grep -c '^id:')"
  texts="$(printf '%s\n' "$got" | grep -c '^text:')"
  [ "$ids" = 3 ] && [ "$texts" = 3 ] || { echo "outside drink choices $ids, drink choices $texts (want 3 + 3)"; return 1; }
}
if r="$(c7)"; then ok 'staff-guest: exactly 6 taps between the markers, 3 outside drink choices'
else bad 'staff-guest: exactly 6 taps between the markers, 3 outside drink choices' "$r"; fi

# 8. (07-B B10b)
# Commands from the signin-button tap to the end of the flow: "<line no>\t<command>".
after_signin() {
  awk '
    /^---[[:space:]]*$/ { body = 1; next }
    body && /^- tapOn:.*id: *"signin-button"/ { on = 1 }
    on && /^- / { printf "%d\t%s\n", NR, $0 }
  ' "$1"
}
c8() {
  local f file sep cs rs la ew why="" r
  for f in staff-guest staff-guest-cancel; do
    file="$M/$f.yaml"
    [ -f "$file" ] || { why="$why [$f.yaml missing]"; continue; }
    [ -n "$(after_signin "$file")" ] || { why="$why [$f: no signin-button tap]"; continue; }
    r="$(after_signin "$file" | awk -F'\t' '
      prev_tap && $2 !~ /^- extendedWaitUntil:/ { print "line " prevln " tapOn not followed by extendedWaitUntil"; bad = 1 }
      { prev_tap = ($2 ~ /^- tapOn:/); prevln = $1 }
      END { if (prev_tap) { print "line " prevln " last tapOn has no wait"; bad = 1 } exit bad }
    ')" || why="$why [$f: $r]"
    sep="$(grep -n '^---[[:space:]]*$' "$file" | head -1 | cut -d: -f1)"
    [ -n "$sep" ] || { why="$why [$f: no ---]"; continue; }
    cs="$(ln_after "$file" "$sep" '^- clearState[[:space:]]*$')"
    rs="$(ln_after "$file" "$sep" '^- runScript:[[:space:]]*scripts/settle\.js')"
    la="$(ln_after "$file" "$sep" '^- launchApp')"
    ew="$(ln_after "$file" "$sep" '^- extendedWaitUntil')"
    { [ -n "$cs" ] && [ -n "$rs" ] && [ -n "$la" ] && [ -n "$ew" ] && [ "$cs" -lt "$rs" ] && [ "$rs" -lt "$la" ] && [ "$la" -lt "$ew" ]; } \
      || why="$why [$f: clearState=${cs:-none} settle=${rs:-none} launchApp=${la:-none} extendedWaitUntil=${ew:-none}]"
    for hook in onFlowStart onFlowComplete; do
      awk -v h="$hook" '
        $0 ~ "^" h ":" { on = 1; next }
        on && /^[^[:space:]]/ { exit }
        on && /runScript:.*scripts\/queue\.js.*ACTION: *end_guests.*CENTER: *e2e-center/ { found = 1 }
        END { exit !found }
      ' "$file" || why="$why [$f: no queue.js end_guests in $hook]"
    done
  done
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c8)"; then ok 'staff-guest: wait after every tap, settle order'
else bad 'staff-guest: wait after every tap, settle order' "$r"; fi

# 9. (07-B B10b)
c9() {
  local f="$M/scripts/queue.js" why="" guard first a start stmt blk
  [ -f "$f" ] || { echo "missing"; return 1; }
  guard="$(grep -n 'test(SUPABASE_URL)' "$f" | head -1 | cut -d: -f1)"
  first="$(grep -nE 'http\.(get|post|request)\(' "$f" | head -1 | cut -d: -f1)"
  [ -n "$guard" ] && [ -n "$first" ] && [ "$guard" -lt "$first" ] || why="$why [guard not before the first http call]"
  grep -Eq "^var GUEST_CENTER = 'e2e-center';" "$f" || why="$why [GUEST_CENTER is not 'e2e-center']"
  for a in last_guest expect_guest end_guests; do
    start="$(grep -nE "^\} else if \(ACTION === '$a'\) \{" "$f" | head -1 | cut -d: -f1)"
    [ -n "$start" ] || { why="$why [$a: no branch]"; continue; }
    [ -n "$guard" ] && [ "$guard" -lt "$start" ] || why="$why [$a: before the localhost guard]"
    stmt="$(awk -v s="$start" 'NR > s && $0 !~ /^[[:space:]]*(\/\/.*)?$/ { print; exit }' "$f")"
    printf '%s' "$stmt" | grep -q 'guestCenterId()' || why="$why [$a: first statement is not guestCenterId()]"
  done
  blk="$(awk "/^\} else if \(ACTION === 'end_guests'\) \{/{on=1;next} on && /^\} else/{exit} on" "$f")"
  printf '%s\n' "$blk" | grep -q 'p_refund: false' || why="$why [end_guests: no p_refund: false]"
  printf '%s\n' "$blk" | grep -q 'p_refund: true' && why="$why [end_guests: p_refund: true]"
  grep -Eq '^[^/]*console\.log' "$f" && why="$why [console.log]"
  grep -E 'throw new Error\(' "$f" | grep -Eq '\.body\b' && why="$why [a thrown message holds a response body]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c9)"; then ok 'queue.js guest actions: guard first, print nothing'
else bad 'queue.js guest actions: guard first, print nothing' "$r"; fi

# 10. (11 B2; spec Test strategy §5 staff-fifo, "One emulator = one UI user"; plan B2/B7 case 10)
#   staff-fifo.yaml: settles before launch (`- clearState` → `- runScript: scripts/settle.js` → `- launchApp` before the
#   first `extendedWaitUntil`, after `---`); queue.js drain at e2e-center in onFlowStart and onFlowComplete; from the
#   sign-in tap on, every `tapOn` is followed (next command) by `extendedWaitUntil`; exactly one UI Start tap, on b's
#   tea (`queue-action-tea-${output.bToken}`), after the colleague's `start_as` runScript for a; every wait for "Mark
#   ready" / "Mark served" requires `enabled: true`; the colleague is made with queue.js staff_create.
#   queue.js staff actions staff_create / start_as / step_as: each branch exists after the localhost guard and its
#   first statement is `guestCenterId()` (E2E Center only); the staff name prefix is 'E2E Tmp Maestro Staff '; the
#   file has no `console.log` and no thrown message holds a response body.
c10() {
  local f="$M/scripts/queue.js" file="$M/staff-fifo.yaml" why="" guard start stmt a r sep cs rs la ew hook sa ui uis
  [ -f "$f" ] || { echo "queue.js missing"; return 1; }
  guard="$(grep -n 'test(SUPABASE_URL)' "$f" | head -1 | cut -d: -f1)"
  grep -Fq "var STAFF_NAME_PREFIX = 'E2E Tmp Maestro Staff ';" "$f" || why="$why [no STAFF_NAME_PREFIX]"
  for a in staff_create start_as; do
    start="$(grep -nE "^\} else if \(ACTION === '$a'( \|\| ACTION === 'step_as')?\) \{" "$f" | head -1 | cut -d: -f1)"
    [ -n "$start" ] || { why="$why [$a: no branch]"; continue; }
    [ -n "$guard" ] && [ "$guard" -lt "$start" ] || why="$why [$a: before the localhost guard]"
    stmt="$(awk -v s="$start" 'NR > s && $0 !~ /^[[:space:]]*(\/\/.*)?$/ { print; exit }' "$f")"
    printf '%s' "$stmt" | grep -q 'guestCenterId()' || why="$why [$a: first statement is not guestCenterId()]"
  done
  grep -Eq "ACTION === 'step_as'" "$f" || why="$why [step_as: no branch]"
  grep -Eq '^[^/]*console\.log' "$f" && why="$why [console.log]"
  grep -E 'throw new Error\(' "$f" | grep -Eq '\.body\b' && why="$why [a thrown message holds a response body]"
  if [ ! -f "$file" ]; then echo "$why [staff-fifo.yaml missing]"; return 1; fi
  sep="$(grep -n '^---[[:space:]]*$' "$file" | head -1 | cut -d: -f1)"
  if [ -z "$sep" ]; then why="$why [staff-fifo: no ---]"
  else
    cs="$(ln_after "$file" "$sep" '^- clearState[[:space:]]*$')"
    rs="$(ln_after "$file" "$sep" '^- runScript:[[:space:]]*scripts/settle\.js')"
    la="$(ln_after "$file" "$sep" '^- launchApp')"
    ew="$(ln_after "$file" "$sep" '^- extendedWaitUntil')"
    { [ -n "$cs" ] && [ -n "$rs" ] && [ -n "$la" ] && [ -n "$ew" ] && [ "$cs" -lt "$rs" ] && [ "$rs" -lt "$la" ] && [ "$la" -lt "$ew" ]; } \
      || why="$why [staff-fifo: clearState=${cs:-none} settle=${rs:-none} launchApp=${la:-none} extendedWaitUntil=${ew:-none}]"
  fi
  for hook in onFlowStart onFlowComplete; do
    awk -v h="$hook" '
      $0 ~ "^" h ":" { on = 1; next }
      on && /^[^[:space:]]/ { exit }
      on && /runScript:.*scripts\/queue\.js.*ACTION: *drain.*CENTER: *e2e-center/ { found = 1 }
      END { exit !found }
    ' "$file" || why="$why [staff-fifo: no queue.js drain in $hook]"
  done
  awk '/^onFlowStart:/{on=1;next} on && /^[^[:space:]]/{exit} on && /scripts\/queue\.js.*ACTION: *staff_create/{f=1} END{exit !f}' "$file" \
    || why="$why [staff-fifo: no queue.js staff_create in onFlowStart]"
  r="$(after_signin "$file" | awk -F'\t' '
    prev_tap && $2 !~ /^- extendedWaitUntil:/ { print "line " prevln " tapOn not followed by extendedWaitUntil"; bad = 1 }
    { prev_tap = ($2 ~ /^- tapOn:/); prevln = $1 }
    END { if (prev_tap) { print "line " prevln " last tapOn has no wait"; bad = 1 } exit bad }
  ')" || why="$why [staff-fifo: $r]"
  uis="$(grep -nE '^- tapOn: \{ id: "queue-action-tea-' "$file")"
  [ "$(printf '%s\n' "$uis" | grep -c .)" = 1 ] || why="$why [staff-fifo: want exactly one queue-action tap]"
  printf '%s' "$uis" | grep -Fq 'queue-action-tea-${output.bToken}' || why="$why [staff-fifo: the UI Start tap is not on b]"
  ui="$(printf '%s' "$uis" | head -1 | cut -d: -f1)"
  sa="$(grep -nE '^- runScript:.*scripts/queue\.js.*ACTION: *start_as.*TOKEN: *"\$\{output\.aToken\}".*KIND: *tea' "$file" | head -1 | cut -d: -f1)"
  { [ -n "$sa" ] && [ -n "$ui" ] && [ "$sa" -lt "$ui" ]; } || why="$why [staff-fifo: the colleague's start_as on a must come before the UI tap]"
  grep -E 'visible: .*text: "Mark (ready|served), token' "$file" | grep -vq 'enabled: true' \
    && why="$why [staff-fifo: a Mark ready/served wait without enabled: true]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c10)"; then ok 'staff-fifo + queue.js staff actions: guard first, drain hooks, one UI Start after the colleague, waits'
else bad 'staff-fifo + queue.js staff actions: guard first, drain hooks, one UI Start after the colleague, waits' "$r"; fi

# 11. (11 B7; spec Test strategy §5 staff-takeover, UX-AC-8 "takeover = 2 taps with confirm", AC-31)
#   staff-takeover.yaml: settles before launch (`- clearState` → `- runScript: scripts/settle.js` → `- launchApp` before
#   the first `extendedWaitUntil`, after `---`); queue.js drain at e2e-center in onFlowStart and onFlowComplete and
#   staff_create in onFlowStart; from the sign-in tap on, every `tapOn` is followed (next command) by
#   `extendedWaitUntil`; exactly one marker pair with exactly 2 `tapOn` between them, in this order:
#   queue-takeover-tea-${output.aToken}, takeover-confirm; every wait for "Mark ready" / "Mark served" requires
#   `enabled: true`; the reverse takeover is the colleague's queue.js takeover_as on b. queue.js takeover_as: branch
#   after the localhost guard, first statement `guestCenterId()` (E2E Center only).
c11() {
  local f="$M/scripts/queue.js" file="$M/staff-takeover.yaml" why="" guard start stmt r sep cs rs la ew hook got want
  [ -f "$f" ] || { echo "queue.js missing"; return 1; }
  guard="$(grep -n 'test(SUPABASE_URL)' "$f" | head -1 | cut -d: -f1)"
  start="$(grep -nE "^\} else if \(ACTION === 'takeover_as'\) \{" "$f" | head -1 | cut -d: -f1)"
  if [ -z "$start" ]; then why="$why [takeover_as: no branch]"
  else
    [ -n "$guard" ] && [ "$guard" -lt "$start" ] || why="$why [takeover_as: before the localhost guard]"
    stmt="$(awk -v s="$start" 'NR > s && $0 !~ /^[[:space:]]*(\/\/.*)?$/ { print; exit }' "$f")"
    printf '%s' "$stmt" | grep -q 'guestCenterId()' || why="$why [takeover_as: first statement is not guestCenterId()]"
  fi
  if [ ! -f "$file" ]; then echo "$why [staff-takeover.yaml missing]"; return 1; fi
  sep="$(grep -n '^---[[:space:]]*$' "$file" | head -1 | cut -d: -f1)"
  if [ -z "$sep" ]; then why="$why [staff-takeover: no ---]"
  else
    cs="$(ln_after "$file" "$sep" '^- clearState[[:space:]]*$')"
    rs="$(ln_after "$file" "$sep" '^- runScript:[[:space:]]*scripts/settle\.js')"
    la="$(ln_after "$file" "$sep" '^- launchApp')"
    ew="$(ln_after "$file" "$sep" '^- extendedWaitUntil')"
    { [ -n "$cs" ] && [ -n "$rs" ] && [ -n "$la" ] && [ -n "$ew" ] && [ "$cs" -lt "$rs" ] && [ "$rs" -lt "$la" ] && [ "$la" -lt "$ew" ]; } \
      || why="$why [staff-takeover: clearState=${cs:-none} settle=${rs:-none} launchApp=${la:-none} extendedWaitUntil=${ew:-none}]"
  fi
  for hook in onFlowStart onFlowComplete; do
    awk -v h="$hook" '
      $0 ~ "^" h ":" { on = 1; next }
      on && /^[^[:space:]]/ { exit }
      on && /runScript:.*scripts\/queue\.js.*ACTION: *drain.*CENTER: *e2e-center/ { found = 1 }
      END { exit !found }
    ' "$file" || why="$why [staff-takeover: no queue.js drain in $hook]"
  done
  awk '/^onFlowStart:/{on=1;next} on && /^[^[:space:]]/{exit} on && /scripts\/queue\.js.*ACTION: *staff_create/{f=1} END{exit !f}' "$file" \
    || why="$why [staff-takeover: no queue.js staff_create in onFlowStart]"
  r="$(after_signin "$file" | awk -F'\t' '
    prev_tap && $2 !~ /^- extendedWaitUntil:/ { print "line " prevln " tapOn not followed by extendedWaitUntil"; bad = 1 }
    { prev_tap = ($2 ~ /^- tapOn:/); prevln = $1 }
    END { if (prev_tap) { print "line " prevln " last tapOn has no wait"; bad = 1 } exit bad }
  ')" || why="$why [staff-takeover: $r]"
  if markers_ok "$file"; then
    got="$(targets "$file")"
    want="$(printf '%s\n' 'id:queue-takeover-tea-${output.aToken}' 'id:takeover-confirm')"
    [ "$got" = "$want" ] || why="$why [staff-takeover: want exactly 2 taps (Take over, confirm), got $(printf '%s\n' "$got" | grep -c .): $(printf '%s' "$got" | tr '\n' '|')]"
  else why="$why [staff-takeover: need exactly one # taps:start before one # taps:end]"; fi
  grep -E 'visible: .*text: "Mark (ready|served), token' "$file" | grep -vq 'enabled: true' \
    && why="$why [staff-takeover: a Mark ready/served wait without enabled: true]"
  grep -Eq '^- runScript:.*scripts/queue\.js.*ACTION: *takeover_as.*TOKEN: *"\$\{output\.bToken\}"' "$file" \
    || why="$why [staff-takeover: no colleague takeover_as on b]"
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c11)"; then ok 'staff-takeover: exactly 2 taps (Take over, confirm), wait after every tap, drain hooks, settle order'
else bad 'staff-takeover: exactly 2 taps (Take over, confirm), wait after every tap, drain hooks, settle order' "$r"; fi

# 12. (11 A8; spec Test strategy §5 "FIFO and one-open hygiene"; cases 10–11 are reserved for 11-B's new flows)
#   queue.js `drain`: its branch exists after the localhost guard, its first statement is `guestCenterId()` (E2E Center
#   only), it cancels with `p_refund: false` and never `p_refund: true`; each of the six staff queue flows runs
#   `queue.js` drain at e2e-center in onFlowStart and in onFlowComplete; in the flows that step orders, every wait
#   for "Mark ready" / "Mark served" after a tap also requires `enabled: true`.
c12() {
  local f="$M/scripts/queue.js" why="" guard start stmt blk fl file hook
  [ -f "$f" ] || { echo "queue.js missing"; return 1; }
  guard="$(grep -n 'test(SUPABASE_URL)' "$f" | head -1 | cut -d: -f1)"
  start="$(grep -nE "^\} else if \(ACTION === 'drain'\) \{" "$f" | head -1 | cut -d: -f1)"
  if [ -z "$start" ]; then why="$why [drain: no branch]"
  else
    [ -n "$guard" ] && [ "$guard" -lt "$start" ] || why="$why [drain: before the localhost guard]"
    stmt="$(awk -v s="$start" 'NR > s && $0 !~ /^[[:space:]]*(\/\/.*)?$/ { print; exit }' "$f")"
    printf '%s' "$stmt" | grep -q 'guestCenterId()' || why="$why [drain: first statement is not guestCenterId()]"
    blk="$(awk "/^\} else if \(ACTION === 'drain'\) \{/{on=1;next} on && /^\} else/{exit} on" "$f")"
    printf '%s\n' "$blk" | grep -q 'p_refund: false' || why="$why [drain: no p_refund: false]"
    printf '%s\n' "$blk" | grep -q 'p_refund: true' && why="$why [drain: p_refund: true]"
  fi
  for fl in staff-queue member-done-tea staff-counter-switch staff-cancel-refund staff-guest staff-guest-cancel; do
    file="$M/$fl.yaml"
    [ -f "$file" ] || { why="$why [$fl.yaml missing]"; continue; }
    for hook in onFlowStart onFlowComplete; do
      awk -v h="$hook" '
        $0 ~ "^" h ":" { on = 1; next }
        on && /^[^[:space:]]/ { exit }
        on && /runScript:.*scripts\/queue\.js.*ACTION: *drain.*CENTER: *e2e-center/ { found = 1 }
        END { exit !found }
      ' "$file" || why="$why [$fl: no queue.js drain in $hook]"
    done
    if grep -Eq 'text: "Mark (ready|served), token' "$file"; then
      grep -E 'visible: .*text: "Mark (ready|served), token' "$file" | grep -vq 'enabled: true' \
        && why="$why [$fl: a Mark ready/served wait without enabled: true]"
    fi
  done
  [ -z "$why" ] || { echo "$why"; return 1; }
}
if r="$(c12)"; then ok 'queue.js drain + the six staff flows drain before and after; Mark ready/served waits need enabled'
else bad 'queue.js drain + the six staff flows drain before and after; Mark ready/served waits need enabled' "$r"; fi

if [ "$fail" -ne 0 ]; then echo "maestro-taps: FAILURES"; exit 1; fi
echo "maestro-taps: all ok"
