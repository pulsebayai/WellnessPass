#!/usr/bin/env bash
# maint keepalive K1 (sdlc/maint/keepalive/plan.md, owner 20 Dec 2026): static + behavioural checks of
# .github/workflows/keepalive.yml, the free-plan pause prevention for dev and staging.
# Cases (one ok/FAIL line each; exit non-zero on any FAIL):
#   1. the workflow file exists.
#   2. triggers are exactly `schedule` and `workflow_dispatch` (block form under `on:`), dispatch has no inputs.
#   3. exactly one cron; minute a single integer 1-59 (never :00), hour a single integer 0-23, day-of-month `*` or
#      `*/1`..`*/3`, month and day-of-week `*` (so the gap between runs is <= 3 days).
#   4. targets are exactly dev and staging: every job has `environment:` equal to its target (a literal, or
#      `${{ matrix.<key> }}` whose list is exactly [dev, staging]); the union over jobs is {dev, staging}; the words
#      prod/production appear on no code line; no `inputs.` expression; every job `runs-on: ubuntu-latest`.
#   5. only `vars.SUPABASE_URL` and `vars.SUPABASE_ANON_KEY` are referenced (both are), only inside jobs (environment
#      variables do not resolve at workflow level); no `secrets.`, no `github.token`/`GITHUB_TOKEN`.
#   6. `permissions: {}` at workflow level; any other `permissions:` is `{}` too; `concurrency:` at workflow level.
#   7. no `uses:` at all (no actions/checkout, no third-party action): the only network call is the run step's curl.
#   8. run scripts: exactly one `curl` per job and no other network tool (wget, nc, ncat, socat, telnet, ssh, scp, gh,
#      python, node, deno, npx, pnpm, ruby, perl, openssl, /dev/tcp, /dev/udp); no failure swallowing
#      (`|| true`, `|| :`, `|| exit 0`, `set +e`, `continue-on-error: true`).
#   9. the key is never printed: no `set -x`/`set -o xtrace`/`bash -x`/`printenv`/`declare -p`/`export -p`/bare `env`,
#      no ACTIONS_STEP_DEBUG/ACTIONS_RUNNER_DEBUG; every script line naming the key (its env name or
#      vars.SUPABASE_ANON_KEY) is a curl line; no echo/printf/cat/tee line names it; curl has no -v/--verbose/--trace*/
#      -i/--include/-k/--insecure.
#  10. behaviour (fake `curl` first on PATH, the run step executed as GitHub runs it, `bash --noprofile --norc -eo
#      pipefail`, once per target with test values for the two variables): the curl call is exactly one POST to
#      `<SUPABASE_URL>/rest/v1/rpc/tv_settings` with exactly the headers `apikey: <key>` and
#      `Content-Type: application/json`, body `{}`, `--fail-with-body`, a max time of 1-20 s, `--retry` 1-2;
#      success only for HTTP 200 with an integer body 1000-30000 (both bounds inclusive); every other status, body or
#      curl error (timeout, DNS) fails the step; curl is called at most once per run (retries are curl's own); the test
#      key value never appears in the output, $GITHUB_STEP_SUMMARY, $GITHUB_OUTPUT or $GITHUB_ENV.
# Parsing: plain grep/awk/bash (no YAML library, as the other wiring tests). Code view = file minus full-line comments
# and trailing ` #` comments. A job is a 2-space key under `jobs:`; a step starts at a `      - ` line (6 spaces);
# `run: |`/`run: |-` blocks or one-line `run:`; `env:` must be block form. The fake curl writes no network traffic.
# Test values only: URL https://keepalive-test.invalid, key test-anon-key-NOT-REAL-9c1e (no real key is read).
set -uo pipefail
export LC_ALL=C
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WF="${1:-$ROOT/.github/workflows/keepalive.yml}"
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1${2:+ — $2}"; fail=1; }
check() { local label="$1"; shift; if "$@"; then ok "$label"; else bad "$label"; fi; }

echo "# 1. workflow file"
if [ ! -f "$WF" ]; then
  bad "keepalive workflow exists" "$WF not found"
  echo "keepalive-wiring: FAILURES"; exit 1
fi
ok "keepalive workflow exists"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
T_URL='https://keepalive-test.invalid'
T_KEY='test-anon-key-NOT-REAL-9c1e'

# Code view: drop full-line comments, strip trailing " # ..." comments.
CODE="$(sed -E -e '/^[[:space:]]*#/d' -e 's/[[:space:]]+#.*$//' "$WF")"

# Top-level block (lines after `^<key>:` up to the next column-0 line).
top_block() { awk -v k="$1" '
  $0 ~ "^" k ":" { inb = 1; next }
  inb && /^[^ ]/ { inb = 0 }
  inb { print }' <<<"$CODE"; }

echo "# 2. triggers"
on_line="$(grep -E '^(on|"on"|'"'"'on'"'"'):' <<<"$CODE" || true)"
check "on: is in block form" bash -c '[[ "$1" =~ ^[^:]+:[[:space:]]*$ ]]' _ "$on_line"
on_keys="$(awk '/^(on|"on"|'"'"'on'"'"'):/ { inb = 1; next } inb && /^[^ ]/ { inb = 0 }
  inb && /^  [A-Za-z_]+:/ { sub(/^  /, ""); sub(/:.*/, ""); print }' <<<"$CODE" | sort | tr '\n' ' ')"
check "triggers are exactly schedule + workflow_dispatch (got: ${on_keys:-none})" test "$on_keys" = "schedule workflow_dispatch "
disp_block="$(awk '/^(on|"on"|'"'"'on'"'"'):/ { o = 1; next } o && /^[^ ]/ { o = 0 }
  o && /^  workflow_dispatch:/ { d = 1; print; next } o && d && /^  [^ ]/ { d = 0 } o && d { print }' <<<"$CODE")"
check "workflow_dispatch has no inputs" bash -c '! grep -Eq "inputs" <<<"$1"' _ "$disp_block"

echo "# 3. cron"
crons="$(grep -E '^[[:space:]]*-[[:space:]]*cron:' <<<"$CODE" | sed -E "s/^[^:]*cron:[[:space:]]*//; s/^['\"]//; s/['\"][[:space:]]*$//" || true)"
n_cron="$(grep -c . <<<"$crons" || true)"
check "exactly one cron (got $n_cron)" test "$n_cron" = 1
cron_ok() {
  local c="$1" mi hr dom mon dow extra
  read -r mi hr dom mon dow extra <<<"$c"
  [ -z "${extra:-}" ] && [ -n "${dow:-}" ] || return 1
  [[ "$mi" =~ ^[0-9]{1,2}$ ]] && [ "$((10#$mi))" -ge 1 ] && [ "$((10#$mi))" -le 59 ] || return 1
  [[ "$hr" =~ ^[0-9]{1,2}$ ]] && [ "$((10#$hr))" -le 23 ] || return 1
  [[ "$dom" =~ ^(\*|\*/[123])$ ]] || return 1
  [ "$mon" = '*' ] && [ "$dow" = '*' ]
}
check "cron minute 1-59, single hour, every <= 3 days (got: ${crons:-none})" cron_ok "$crons"

echo "# 4. targets"
jobs_text="$(top_block jobs)"
mapfile -t JOBS < <(grep -E '^  [A-Za-z0-9_-]+:[[:space:]]*$' <<<"$jobs_text" | sed -E 's/^  //; s/:.*//')
job_block() { awk -v j="$1" '
  $0 ~ "^  " j ":[[:space:]]*$" { inb = 1; next }
  inb && /^  [^ ]/ { inb = 0 }
  inb { print }' <<<"$jobs_text"; }
check "at least one job" test "${#JOBS[@]}" -ge 1
# Prints the target values of a job (one per line), or nothing if environment is missing/unsupported.
job_targets() {
  local jb env_v mkey
  jb="$(job_block "$1")"
  env_v="$(grep -E '^    environment:' <<<"$jb" | head -1 | sed -E 's/^    environment:[[:space:]]*//')"
  if [ -z "$env_v" ]; then # environment:\n      name: x
    env_v="$(awk '/^    environment:[[:space:]]*$/ { e = 1; next } e && /^      name:/ { sub(/^      name:[[:space:]]*/, ""); print; exit } e && /^    [^ ]/ { exit }' <<<"$jb")"
  fi
  env_v="$(sed -E "s/^['\"]//; s/['\"]$//" <<<"$env_v")"
  if [[ "$env_v" =~ ^\$\{\{[[:space:]]*matrix\.([A-Za-z0-9_-]+)[[:space:]]*\}\}$ ]]; then
    mkey="${BASH_REMATCH[1]}"
    awk -v k="$mkey" '
      $0 ~ "^[[:space:]]+" k ":[[:space:]]*\\[" { s = $0; sub(/^[^\[]*\[/, "", s); sub(/\].*$/, "", s); n = split(s, a, ","); for (i = 1; i <= n; i++) { v = a[i]; gsub(/[[:space:]'"'"'"]/, "", v); print v } exit }
      $0 ~ "^[[:space:]]+" k ":[[:space:]]*$" { match($0, /^[[:space:]]+/); ind = RLENGTH; l = 1; next }
      l && /^[[:space:]]+-/ { v = $0; sub(/^[[:space:]]+-[[:space:]]*/, "", v); gsub(/[[:space:]'"'"'"]/, "", v); print v; next }
      l { exit }' <<<"$jb"
  elif [ -n "$env_v" ] && [[ "$env_v" != *'${{'* ]]; then
    echo "$env_v"
  fi
}
declare -A JOB_TARGETS=()
all_t=""
for j in "${JOBS[@]}"; do
  t="$(job_targets "$j" | sort -u | tr '\n' ' ')"
  JOB_TARGETS[$j]="$t"
  check "job $j has environment = its target (literal or matrix; got: ${t:-none})" test -n "$t"
  all_t+="$t"
  check "job $j runs-on: ubuntu-latest" bash -c 'grep -Eq "^    runs-on:[[:space:]]*ubuntu-latest[[:space:]]*$" <<<"$1"' _ "$(job_block "$j")"
done
union="$(tr ' ' '\n' <<<"$all_t" | grep . | sort -u | tr '\n' ' ')"
n_all="$(tr ' ' '\n' <<<"$all_t" | grep -c . || true)"
check "targets are exactly dev + staging (got: ${union:-none})" test "$union" = "dev staging "
check "each target appears in exactly one job run (got $n_all)" test "$n_all" = 2
check "no prod/production on any code line" bash -c '! grep -Eiq "(^|[^a-z])prod(uction)?([^a-z]|$)" <<<"$1"' _ "$CODE"
check "no inputs. expression" bash -c '! grep -Eq "inputs\." <<<"$1"' _ "$CODE"

echo "# 5. variables and secrets"
vars_used="$(grep -Eo 'vars\.[A-Za-z0-9_]+' <<<"$CODE" | sort -u | tr '\n' ' ')"
check "only vars.SUPABASE_ANON_KEY and vars.SUPABASE_URL, both referenced (got: ${vars_used:-none})" \
  test "$vars_used" = "vars.SUPABASE_ANON_KEY vars.SUPABASE_URL "
check "vars.* referenced only inside jobs (indent >= 4)" bash -c '! grep -E "vars\." <<<"$1" | grep -Eq "^ {0,3}[^ ]"' _ "$CODE"
check "no secrets. reference" bash -c '! grep -Eq "secrets\." <<<"$1"' _ "$CODE"
check "no github.token / GITHUB_TOKEN" bash -c '! grep -Eq "github\.token|GITHUB_TOKEN" <<<"$1"' _ "$CODE"

echo "# 6. permissions and concurrency"
check "permissions: {} at workflow level" bash -c 'grep -Eq "^permissions:[[:space:]]*\{[[:space:]]*\}[[:space:]]*$" <<<"$1"' _ "$CODE"
check "every permissions: is {}" bash -c '! grep -E "^[[:space:]]*permissions:" <<<"$1" | grep -Evq "permissions:[[:space:]]*\{[[:space:]]*\}[[:space:]]*$"' _ "$CODE"
check "concurrency: at workflow level" bash -c 'grep -Eq "^concurrency:" <<<"$1"' _ "$CODE"

echo "# 7. no actions"
check "no uses: (no actions/checkout, no third-party action)" bash -c '! grep -Eq "^[[:space:]]*(-[[:space:]]+)?uses:" <<<"$1"' _ "$CODE"

# Steps of a job: blocks separated by \x1e.
job_steps() { awk '
  function flush() { if (inb) printf "%s\036\n", blk; blk = ""; inb = 0 }
  /^      - / { flush(); inb = 1; blk = $0 "\n"; next }
  inb && /^ {0,5}[^ ]/ { flush(); next }
  inb { blk = blk $0 "\n" }
  END { flush() }' <<<"$(job_block "$1")"; }
# Run script of one step block (stdin), indentation stripped.
step_run() { awk '
  function ind(s) { match(s, /^ */); return RLENGTH }
  !inr && /^[ -]*run:/ {
    line = $0; k = index(line, "run:"); rest = substr(line, k + 4); sub(/^[[:space:]]+/, "", rest)
    if (rest ~ /^[|>][-+]?[[:space:]]*$/) { inr = 1; kind = k - 1; next }
    print rest; exit
  }
  inr {
    if ($0 ~ /^[[:space:]]*$/) { buf[++n] = ""; next }
    if (ind($0) <= kind) exit
    buf[++n] = $0; i = ind($0); if (min == "" || i < min) min = i
  }
  END { for (x = 1; x <= n; x++) print (buf[x] == "" ? "" : substr(buf[x], min + 1)) }'; }
# Joins backslash continuations into logical lines, drops comment lines.
logical() { awk '{ if (acc != "") $0 = acc " " $0; if ($0 ~ /\\[[:space:]]*$/) { sub(/\\[[:space:]]*$/, ""); acc = $0; next } acc = ""; if ($0 !~ /^[[:space:]]*#/) print }'; }

export -f logical
echo "# 8. run scripts: one curl, no other network tool, nothing swallowed"
declare -A CURL_STEP=()
for j in "${JOBS[@]}"; do
  n_c=0; all_run=""
  while IFS= read -r -d $'\036' st; do
    r="$(step_run <<<"$st")"
    all_run+="$r"$'\n'
    c="$(logical <<<"$r" | grep -Ec '(^|[^A-Za-z0-9_-])curl([[:space:]]|$)' || true)"
    if [ "$c" -gt 0 ]; then n_c=$((n_c + c)); CURL_STEP[$j]="$st"; fi
  done < <(job_steps "$j")
  check "job $j: exactly one curl in its run scripts (got $n_c)" test "$n_c" = 1
  check "job $j: no other network tool" bash -c '! logical <<<"$1" | grep -Eq "(^|[^A-Za-z0-9_./-])(wget|nc|ncat|socat|telnet|ssh|scp|gh|python3?|node|deno|npx|pnpm|ruby|perl|openssl)([[:space:]]|$)|/dev/(tcp|udp)"' _ "$all_run"
done
LOOSE_RE='(\|\|[[:space:]]*(true|:|exit[[:space:]]+0)([[:space:];]|$))|(set[[:space:]]+\+e)|(continue-on-error:[[:space:]]*true)'
check "no failure swallowing (|| true, || :, || exit 0, set +e, continue-on-error: true)" bash -c '! grep -Eq "$2" <<<"$1"' _ "$CODE" "$LOOSE_RE"

echo "# 9. the key is never printed"
KEY_NAMES="$(grep -E '^[[:space:]]+[A-Za-z_][A-Za-z0-9_]*:[[:space:]]*\$\{\{[[:space:]]*vars\.SUPABASE_ANON_KEY[[:space:]]*\}\}' <<<"$CODE" | sed -E 's/^[[:space:]]+//; s/:.*//' | sort -u)"
key_re='vars\.SUPABASE_ANON_KEY'
for n in $KEY_NAMES; do key_re+="|\\\$\\{?$n([^A-Za-z0-9_]|$)"; done
check "no set -x / xtrace / bash -x / printenv / declare -p / export -p / bare env" \
  bash -c '! grep -Eq "set[[:space:]]+-[a-wyz]*x|set[[:space:]]+-o[[:space:]]+xtrace|bash[[:space:]]+-[a-z]*x|printenv|declare[[:space:]]+-p|export[[:space:]]+-p|(^|[;&|][[:space:]]*)env[[:space:]]*($|[;&|])" <<<"$1"' _ "$CODE"
check "no ACTIONS_STEP_DEBUG / ACTIONS_RUNNER_DEBUG" bash -c '! grep -Eq "ACTIONS_(STEP|RUNNER)_DEBUG" <<<"$1"' _ "$CODE"
for j in "${JOBS[@]}"; do
  rs=""; while IFS= read -r -d $'\036' st; do rs+="$(step_run <<<"$st")"$'\n'; done < <(job_steps "$j")
  key_lines="$(logical <<<"$rs" | grep -E "$key_re" || true)"
  check "job $j: every script line naming the key is the curl line" \
    bash -c '! grep -Evq "(^|[^A-Za-z0-9_-])curl[[:space:]]" <<<"$1"' _ "$key_lines"
  check "job $j: no echo/printf/cat/tee line names the key" \
    bash -c '! grep -Eq "(^|[^A-Za-z0-9_])(echo|printf|cat|tee)([[:space:]]|$)" <<<"$1"' _ "$key_lines"
  curl_l="$(logical <<<"$rs" | grep -E '(^|[^A-Za-z0-9_-])curl([[:space:]]|$)' || true)"
  check "job $j: curl has no -v/--verbose/--trace*/-i/--include/-k/--insecure" \
    bash -c '! grep -Eq "[[:space:]](-[A-Za-z]*[vik][A-Za-z]*|--verbose|--trace[a-z-]*|--include|--insecure)([[:space:]=]|$)" <<<"$1"' _ "$curl_l"
done

echo "# 10. behaviour (fake curl)"
mkdir -p "$TMP/bin"
cat >"$TMP/bin/curl" <<'FAKE'
#!/usr/bin/env bash
# Test double: records its argv (one per line, record separated by \x1e), never opens a network connection.
{ printf '%s\n' "$@"; printf '\036\n'; } >>"$FAKE_LOG"
out=""; wfmt=""; failmode=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o|--output) out="$2"; shift ;;
    --output=*) out="${1#--output=}" ;;
    -w|--write-out) wfmt="$2"; shift ;;
    --write-out=*) wfmt="${1#--write-out=}" ;;
    --fail-with-body) failmode=body ;;
    -f|--fail) failmode=nobody ;;
    -[A-Za-z]*o) out="$2"; shift ;;
    -[A-Za-z]*w) wfmt="$2"; shift ;;
    -[A-Za-z]*f*) [ -z "$failmode" ] && failmode=nobody ;;
  esac
  shift
done
st="$FAKE_STATUS"; rc=0
if [ "${FAKE_RC:-0}" != 0 ]; then st=000; rc="$FAKE_RC"
elif [ "$st" -ge 400 ] && [ -n "$failmode" ]; then rc=22; fi
if [ "$st" != 000 ] && [ "$failmode" != nobody -o "$st" -lt 400 ]; then
  if [ -n "$out" ] && [ "$out" != - ]; then printf '%s' "$FAKE_BODY" >"$out"; else printf '%s' "$FAKE_BODY"; fi
elif [ -n "$out" ] && [ "$out" != - ]; then : >"$out"; fi
if [ -n "$wfmt" ]; then
  w="${wfmt//%\{http_code\}/$st}"; w="${w//%\{response_code\}/$st}"
  printf '%b' "$w"
fi
exit "$rc"
FAKE
chmod +x "$TMP/bin/curl"

# env: blocks (workflow-level + the job's own) -> NAME=value lines, with test values substituted.
env_pairs() { awk '
  function ind(s) { match(s, /^ */); return RLENGTH }
  /^[[:space:]]*(- )?env:[[:space:]]*$/ { e = 1; ei = ind($0); next }
  e && /^[[:space:]]*$/ { next }
  e && ind($0) <= ei { e = 0 }
  e && /^[[:space:]]+[A-Za-z_][A-Za-z0-9_]*:/ { s = $0; sub(/^[[:space:]]+/, "", s); print s }'; }
subst() { # text, target -> text with test values; returns 1 if an unsupported ${{ }} remains
  local s="$1" t="$2"
  s="$(perl -pe 's/\$\{\{\s*vars\.SUPABASE_URL\s*\}\}/$ENV{T_URL}/g; s/\$\{\{\s*vars\.SUPABASE_ANON_KEY\s*\}\}/$ENV{T_KEY}/g; s/\$\{\{\s*matrix\.[A-Za-z0-9_-]+\s*\}\}/$ENV{T_TARGET}/g; s/\$\{\{\s*env\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/\$$1/g' <<<"$s" 2>/dev/null)" || return 1
  printf '%s' "$s"
  ! grep -q '\${{' <<<"$s"
}
export T_URL T_KEY

# One run of the curl step: status, body, curl rc -> sets RUN_RC, RUN_OUT (stdout+stderr+summary files), RUN_CALLS.
run_case() {
  local job="$1" target="$2" status="$3" body="$4" crc="${5:-0}" script envs line name val
  local pre="$TMP/$job-$target" # separate local: in one `local`, $job would expand before it is assigned (set -u)
  rm -rf "$pre"; mkdir -p "$pre"
  export T_TARGET="$target"
  if ! script="$(subst "$(step_run <<<"${CURL_STEP[$job]}")" "$target")"; then RUN_RC=99; RUN_OUT="unsupported expression in run script"; RUN_CALLS=0; return; fi
  printf '%s\n' "$script" >"$pre/step.sh"
  : >"$pre/env.sh"
  envs="$( { echo 'env:'; top_block env; } | env_pairs; job_block "$job" | env_pairs)"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    name="${line%%:*}"; val="${line#*:}"; val="${val#"${val%%[![:space:]]*}"}"
    val="$(sed -E "s/^'(.*)'$/\\1/; s/^\"(.*)\"$/\\1/" <<<"$val")"
    if ! val="$(subst "$val" "$target")"; then RUN_RC=99; RUN_OUT="unsupported expression in env $name"; RUN_CALLS=0; return; fi
    printf 'export %s=%q\n' "$name" "$val" >>"$pre/env.sh"
  done <<<"$envs"
  : >"$pre/summary" >"$pre/output" >"$pre/genv" >"$pre/calls"
  RUN_OUT="$(cd "$pre" && env -i HOME="$pre" PATH="$TMP/bin:/usr/local/bin:/usr/bin:/bin" \
    FAKE_LOG="$pre/calls" FAKE_STATUS="$status" FAKE_BODY="$body" FAKE_RC="$crc" \
    GITHUB_STEP_SUMMARY="$pre/summary" GITHUB_OUTPUT="$pre/output" GITHUB_ENV="$pre/genv" RUNNER_TEMP="$pre" \
    bash --noprofile --norc -c '. ./env.sh; exec bash --noprofile --norc -eo pipefail ./step.sh' 2>&1)"
  RUN_RC=$?
  RUN_OUT+=$'\n'"$(cat "$pre/summary" "$pre/output" "$pre/genv")"
  RUN_CALLS="$(grep -c $'\036' "$pre/calls" || true)"
  RUN_ARGS="$(cat "$pre/calls")"
}
args_ok() { # recorded argv (one per line) -> 0 if the call matches the design; prints the first problem
  local -a a; mapfile -t a < <(grep -v $'\036' <<<"$1")
  local i n=${#a[@]} post=0 url="" nurl=0 data="" fwb=0 mt="" rt="" hdrs=()
  for ((i = 0; i < n; i++)); do
    case "${a[i]}" in
      -X|--request) [ "${a[i+1]:-}" = POST ] && post=1; i=$((i + 1)) ;;
      -XPOST|--request=POST) post=1 ;;
      -H|--header) hdrs+=("${a[i+1]:-}"); i=$((i + 1)) ;;
      -d|--data|--data-raw|--data-binary) data="${a[i+1]:-}"; i=$((i + 1)) ;;
      --data=*|--data-raw=*|--data-binary=*) data="${a[i]#*=}" ;;
      --fail-with-body) fwb=1 ;;
      -m|--max-time) mt="${a[i+1]:-}"; i=$((i + 1)) ;;
      --max-time=*) mt="${a[i]#*=}" ;;
      --retry) rt="${a[i+1]:-}"; i=$((i + 1)) ;;
      --retry=*) rt="${a[i]#*=}" ;;
      -o|--output|-w|--write-out|--retry-delay|--retry-max-time|--connect-timeout) i=$((i + 1)) ;;
      http://*|https://*) url="${a[i]}"; nurl=$((nurl + 1)) ;;
    esac
  done
  [ "$post" = 1 ] || { echo "not -X POST"; return 1; }
  [ "$nurl" = 1 ] && [ "$url" = "$T_URL/rest/v1/rpc/tv_settings" ] || { echo "URL not exactly <SUPABASE_URL>/rest/v1/rpc/tv_settings (got $nurl: ${url//$T_KEY/<key>})"; return 1; }
  [ "${#hdrs[@]}" = 2 ] || { echo "expected exactly 2 headers, got ${#hdrs[@]}"; return 1; }
  local h ak=0 ct=0
  for h in "${hdrs[@]}"; do
    [ "$h" = "apikey: $T_KEY" ] && ak=1
    shopt -s nocasematch; [[ "$h" == "content-type: application/json" ]] && ct=1; shopt -u nocasematch
  done
  [ "$ak" = 1 ] || { echo "no 'apikey: <SUPABASE_ANON_KEY>' header"; return 1; }
  [ "$ct" = 1 ] || { echo "no 'Content-Type: application/json' header"; return 1; }
  [ "$data" = '{}' ] || { echo "body is not {}"; return 1; }
  [ "$fwb" = 1 ] || { echo "no --fail-with-body"; return 1; }
  [[ "$mt" =~ ^[0-9]+$ ]] && [ "$mt" -ge 1 ] && [ "$mt" -le 20 ] || { echo "max time not 1-20 s (got '${mt}')"; return 1; }
  [[ "$rt" =~ ^[0-9]+$ ]] && [ "$rt" -ge 1 ] && [ "$rt" -le 2 ] || { echo "--retry not 1-2 (got '${rt}')"; return 1; }
}

for j in "${JOBS[@]}"; do
  [ -n "${CURL_STEP[$j]:-}" ] || { bad "job $j: behaviour" "no curl step"; continue; }
  if ! grep -Eq '^[[:space:]]+shell:' <<<"${CURL_STEP[$j]}"; then ok "job $j: curl step uses the default shell"
  else check "job $j: curl step shell is bash" bash -c 'grep -Eq "^[[:space:]]+shell:[[:space:]]*bash[[:space:]]*$" <<<"$1"' _ "${CURL_STEP[$j]}"; fi
  for t in ${JOB_TARGETS[$j]}; do
    run_case "$j" "$t" 200 2000
    check "$j/$t: 200 + 2000 passes (rc $RUN_RC)" test "$RUN_RC" = 0
    check "$j/$t: curl called exactly once" test "$RUN_CALLS" = 1
    if why="$(args_ok "$RUN_ARGS")"; then ok "$j/$t: request = POST rpc/tv_settings, apikey + Content-Type, {}, --fail-with-body, max time, retry"
    else bad "$j/$t: request matches the design" "$why"; fi
    check "$j/$t: output shows the status and the integer" bash -c 'grep -q 200 <<<"$1" && grep -q 2000 <<<"$1"' _ "$RUN_OUT"
    check "$j/$t: key value never in output or step files" bash -c '! grep -qF "$2" <<<"$1"' _ "$RUN_OUT" "$T_KEY"
    for b in 1000 30000; do
      run_case "$j" "$t" 200 "$b"
      check "$j/$t: 200 + $b passes (inclusive bound; rc $RUN_RC)" test "$RUN_RC" = 0
    done
    for b in 999 30001 0 -2000 2000.5 abc '' '[2000]' '{"tv_poll_interval_ms":2000}' '"2000"' $'2000\n2000'; do
      run_case "$j" "$t" 200 "$b"
      check "$j/$t: 200 + body $(printf '%q' "$b") fails" test "$RUN_RC" != 0
      check "$j/$t: at most one curl call (body $(printf '%q' "$b"))" test "$RUN_CALLS" -le 1
      check "$j/$t: key never printed (body $(printf '%q' "$b"))" bash -c '! grep -qF "$2" <<<"$1"' _ "$RUN_OUT" "$T_KEY"
    done
    for s in 201 204 301 401 404 500 503; do
      run_case "$j" "$t" "$s" 2000
      check "$j/$t: HTTP $s fails" test "$RUN_RC" != 0
      check "$j/$t: key never printed (HTTP $s)" bash -c '! grep -qF "$2" <<<"$1"' _ "$RUN_OUT" "$T_KEY"
    done
    for c in 6 7 28 35; do
      run_case "$j" "$t" 200 2000 "$c"
      check "$j/$t: curl error $c fails" test "$RUN_RC" != 0
      check "$j/$t: at most one curl call (curl error $c)" test "$RUN_CALLS" -le 1
    done
  done
done

if [ "$fail" = 0 ]; then echo "keepalive-wiring: all cases pass"; else echo "keepalive-wiring: FAILURES"; fi
exit "$fail"
