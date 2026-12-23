#!/usr/bin/env bash
# 14 S8 (spec T2, T1, C-3; plan S8; rulings R1 (A1-dup), R3, R4, R5): static checks of the CI wiring of the web app.
# Plain grep/awk (no YAML library in the repo), the same block rules as regression-wiring.test.sh: a "job" is the block
# from a `  <name>:` line (2-space key) to the next one; a "step" is the block from a `      - ` line (6-space step item)
# to the next one, or to the first less-indented non-blank line.
# ci.yml, job `web-app-e2e` (T2):
#   1. the job exists, is named `web-app e2e…`, `needs: changes`, `if: needs.changes.outputs.code == 'true'`,
#      runs on ubuntu-latest. Comment lines inside a job never count as a step's command.
#   2. steps 1–10 in this order (each exactly once in the job):
#        1 `supabase start`, with the very same run line (incl. the #24 port range and the one retry) as `web-e2e`;
#        2 the wp-* cron switch-off, the step right after the start (its contents: regression-wiring.test.sh case 12);
#        3 `pnpm install --frozen-lockfile`;
#        4 export local keys (`supabase status -o env`; SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY);
#        5 `supabase functions serve --env-file supabase/functions/ci.env` with the pin-login readiness loop;
#        6 `FIXTURE_PIN=482915 node scripts/seed-fixtures.ts`;
#        7 `pnpm build:web-app` with EXPO_PUBLIC_SUPABASE_URL = http://127.0.0.1:54321, EXPO_PUBLIC_SUPABASE_ANON_KEY
#          from the exported local anon key, EXPO_PUBLIC_WP_ENV = ci; no service key, secret or `secrets.` there;
#        8 `pnpm --filter @wp/web exec playwright install --with-deps chromium webkit`;
#        9 `pnpm --filter @wp/web exec playwright test -c e2e/web-app/playwright.config.ts`;
#       10 `if: always()` upload-artifact of test-results/ named `results-web-app-e2e`.
#   3. no line of the job names WP_WEB or EXPO_PUBLIC_WP_SCAN_HOOK (the build script sets both for its child only; T2
#      step 7, eas-scan-hook.test.sh check 2); no `secrets.`, no continue-on-error; steps 3, 6–9 swallow no failure.
#   4. `summary.needs` contains web-app-e2e and still every earlier job; summary `if` unchanged.
# ci.yml, job `web-e2e` (T2 last bullet):
#   5. the step running `pnpm --filter @wp/web build` has exactly the env line
#      `NEXT_PUBLIC_WP_WEB_APP_URL: http://127.0.0.1:8081`; the job names the variable nowhere else.
# Origin alignment (C-3; A1-dup, ruling R1):
#   6. supabase/functions/ci.env has exactly one WEB_APP_ORIGINS line and its value is empty; the pw-web config's
#      default baseURL and its webServer url are `http://127.0.0.1:8081`, equal to the web-e2e value; none of ci.env,
#      the pw-web config, job web-app-e2e or the web-e2e env line names `localhost`.
# Playwright configs (T1; approved L-1 #3):
#   7. apps/web/playwright.config.ts: the `chromium` project carries `testIgnore: /\/web-app\//` (console run never
#      picks up e2e/web-app/**); the pw-web config writes `junit-web-app-e2e.xml` (read by regression-summary.ts),
#      reuses `../global-teardown.ts`, runs `pnpm serve:web-app` from the repo root, traces off on hosted targets, and
#      has the projects web-app-chromium (Pixel 7), web-app-webkit (iPad (gen 7)), web-app-desktop (Desktop Chrome)
#      and web-app-setup.
# Never reads or prints a secret value.
set -uo pipefail
export LC_ALL=C
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CI="$ROOT/.github/workflows/ci.yml"
CIENV="$ROOT/supabase/functions/ci.env"
PWWEB="$ROOT/apps/web/e2e/web-app/playwright.config.ts"
PWCON="$ROOT/apps/web/playwright.config.ts"
ORIGIN='http://127.0.0.1:8081'
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }
check() { # label, command…
  local label="$1"; shift
  if "$@"; then ok "$label"; else bad "$label"; fi
}
LOOSE_RE='(\|\|[[:space:]]*(true|:|exit[[:space:]]+0)([[:space:];]|$))|(set[[:space:]]+\+e)|(continue-on-error:[[:space:]]*true)'

# Prints the job named $2 (2-space key "  <name>:" to the next 2-space key) of file $1.
job_of() { NAME="$2" awk '/^  [A-Za-z0-9_-]+:[[:space:]]*$/ { injob = ($0 == "  " ENVIRON["NAME"] ":") } injob' "$1"; }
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
# Index of the only step (in array STEPS) matching ERE $1 outside comment lines; -1 if none, -2 if more than one.
only_step() {
  local re="$1" i found=-1
  for i in "${!STEPS[@]}"; do
    if grep -Ev '^[[:space:]]*#' <<<"${STEPS[$i]}" | grep -Eq -- "$re"; then
      if [ "$found" -ge 0 ]; then echo -2; return; fi
      found=$i
    fi
  done
  echo "$found"
}
# The run line holding `supabase start` in a job text.
start_line() { grep -E '^[[:space:]]*(- )?run:.*supabase[[:space:]]+start' <<<"$1" | head -n 1 | sed -E 's/^[[:space:]]*(- )?run:[[:space:]]*//'; }

[ -f "$CI" ] || { echo "FAIL ci.yml not found"; echo "web-app-wiring: FAILURES"; exit 1; }
WA="$(job_of "$CI" web-app-e2e)"
WE="$(job_of "$CI" web-e2e)"

echo "# 1. ci.yml job web-app-e2e (spec T2)"
if [ -z "$WA" ]; then
  bad 'web-app-wiring: ci.yml has no job web-app-e2e (spec T2)'
else
  ok 'ci.yml has a job web-app-e2e'
  check 'web-app-e2e: name starts with "web-app e2e"' grep -Eq '^    name:[[:space:]]*["'"'"']?web-app e2e' <<<"$WA"
  check 'web-app-e2e: needs: changes' grep -Eq '^    needs:[[:space:]]*changes[[:space:]]*$' <<<"$WA"
  check "web-app-e2e: if: needs.changes.outputs.code == 'true'" \
    grep -Eq "^    if:[[:space:]]*needs\.changes\.outputs\.code[[:space:]]*==[[:space:]]*'true'[[:space:]]*$" <<<"$WA"
  check 'web-app-e2e: runs-on: ubuntu-latest' grep -Eq '^    runs-on:[[:space:]]*ubuntu-latest[[:space:]]*$' <<<"$WA"
fi

echo "# 2. web-app-e2e steps 1-10 in order (spec T2)"
if [ -n "$WA" ]; then
  mapfile -d $'\036' -t STEPS < <(all_steps <<<"$WA")
  i_start=$(only_step 'supabase[[:space:]]+start')
  i_cron=$(only_step 'cron\.alter_job')
  i_install=$(only_step 'pnpm[[:space:]]+install[[:space:]]+--frozen-lockfile')
  i_keys=$(only_step 'supabase[[:space:]]+status[[:space:]]+-o[[:space:]]+env')
  i_serve=$(only_step 'supabase[[:space:]]+functions[[:space:]]+serve[[:space:]]+--env-file[[:space:]]+supabase/functions/ci\.env')
  i_seed=$(only_step 'FIXTURE_PIN=482915[[:space:]]+node[[:space:]]+scripts/seed-fixtures\.ts')
  i_build=$(only_step 'pnpm[[:space:]]+build:web-app')
  i_pwi=$(only_step 'playwright[[:space:]]+install')
  i_pwt=$(only_step 'playwright[[:space:]]+test')
  i_up=$(only_step 'results-web-app-e2e')
  for pair in "1 supabase start:$i_start" "2 cron switch-off:$i_cron" "3 pnpm install:$i_install" "4 export local keys:$i_keys" \
              "5 functions serve:$i_serve" "6 seed fixtures:$i_seed" "7 pnpm build:web-app:$i_build" \
              "8 playwright install:$i_pwi" "9 playwright test:$i_pwt" "10 upload artifact:$i_up"; do
    label="${pair%%:*}"; idx="${pair##*:}"
    case "$idx" in
      -1) bad "web-app-e2e: step $label missing" ;;
      -2) bad "web-app-e2e: step $label appears in more than one step" ;;
      *) ok "web-app-e2e: step $label present once" ;;
    esac
  done
  check 'web-app-e2e: cron switch-off is the step right after supabase start' \
    test "$i_start" -ge 0 -a "$i_cron" -eq $((i_start + 1))
  in_order=1; prev=-1
  for idx in "$i_start" "$i_cron" "$i_install" "$i_keys" "$i_serve" "$i_seed" "$i_build" "$i_pwi" "$i_pwt" "$i_up"; do
    if [ "$idx" -lt 0 ] || [ "$idx" -le "$prev" ]; then in_order=0; fi
    prev=$idx
  done
  check 'web-app-e2e: steps 1-10 come in the spec order' test "$in_order" = 1

  wa_start="$(start_line "$WA")"; we_start="$(start_line "$WE")"
  check 'web-app-e2e: supabase start line is identical to web-e2e (#24 port range + one retry)' \
    test -n "$wa_start" -a "$wa_start" = "$we_start"
  if [ "$i_keys" -ge 0 ]; then
    k="${STEPS[$i_keys]}"
    check 'step 4 exports SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY to GITHUB_ENV' bash -c '
      grep -q "SUPABASE_URL=" <<<"$1" && grep -q "SUPABASE_ANON_KEY=" <<<"$1" &&
      grep -q "SUPABASE_SERVICE_ROLE_KEY=" <<<"$1" && grep -q "GITHUB_ENV" <<<"$1"' _ "$k"
  fi
  if [ "$i_serve" -ge 0 ]; then
    check 'step 5 waits for pin-login readiness (functions/v1/pin-login loop)' \
      grep -Eq 'functions/v1/pin-login' <<<"${STEPS[$i_serve]}"
  fi
  if [ "$i_build" -ge 0 ]; then
    b="${STEPS[$i_build]}"
    check 'step 7: EXPO_PUBLIC_SUPABASE_URL is http://127.0.0.1:54321' \
      grep -Eq "EXPO_PUBLIC_SUPABASE_URL(:[[:space:]]*|=)[\"']?http://127\.0\.0\.1:54321[\"']?([[:space:]]|$)" <<<"$b"
    check 'step 7: EXPO_PUBLIC_SUPABASE_ANON_KEY comes from the exported local anon key (SUPABASE_ANON_KEY)' \
      grep -Eq 'EXPO_PUBLIC_SUPABASE_ANON_KEY(:[[:space:]]*|=)["'"'"']?(\$\{\{[[:space:]]*env\.SUPABASE_ANON_KEY[[:space:]]*\}\}|\$\{?SUPABASE_ANON_KEY\}?)' <<<"$b"
    check 'step 7: EXPO_PUBLIC_WP_ENV is ci' \
      grep -Eq "EXPO_PUBLIC_WP_ENV(:[[:space:]]*|=)[\"']?ci[\"']?([[:space:]]|$)" <<<"$b"
    check 'step 7: no service key, secret key or secrets. in the build step' bash -c '
      ! grep -Eq "SERVICE_ROLE|SECRET_KEY|secrets\.|sb_secret_" <<<"$1"' _ "$b"
  fi
  if [ "$i_pwi" -ge 0 ]; then
    check 'step 8: pnpm --filter @wp/web exec playwright install --with-deps chromium webkit' \
      grep -Eq 'pnpm[[:space:]]+--filter[[:space:]]+@wp/web[[:space:]]+exec[[:space:]]+playwright[[:space:]]+install[[:space:]]+--with-deps[[:space:]]+chromium[[:space:]]+webkit[[:space:]]*$' <<<"${STEPS[$i_pwi]}"
  fi
  if [ "$i_pwt" -ge 0 ]; then
    check 'step 9: pnpm --filter @wp/web exec playwright test -c e2e/web-app/playwright.config.ts' \
      grep -Eq 'pnpm[[:space:]]+--filter[[:space:]]+@wp/web[[:space:]]+exec[[:space:]]+playwright[[:space:]]+test[[:space:]]+-c[[:space:]]+e2e/web-app/playwright\.config\.ts([[:space:]]|$)' <<<"${STEPS[$i_pwt]}"
  fi
  if [ "$i_up" -ge 0 ]; then
    u="${STEPS[$i_up]}"
    check 'step 10: if: always() upload of test-results/ named results-web-app-e2e' bash -c '
      grep -q "uses: actions/upload-artifact" <<<"$1" && grep -Eq "^ +(- )?if: always\(\)" <<<"$1" && grep -Eq "path: test-results/?[ ,}]" <<<"$1" &&
      grep -Eq "name: ['"'"'\"]?results-web-app-e2e['"'"'\"]?[ ,}]" <<<"$1"' _ "$u"
  fi

  echo "# 3. web-app-e2e names no WP_WEB / scan hook, uses no secret, swallows nothing"
  check 'web-app-e2e: no line names WP_WEB' bash -c '! grep -Eq "(^|[^A-Za-z0-9_])WP_WEB([^A-Za-z0-9_]|$)" <<<"$1"' _ "$WA"
  check 'web-app-e2e: no line names EXPO_PUBLIC_WP_SCAN_HOOK' bash -c '! grep -q "EXPO_PUBLIC_WP_SCAN_HOOK" <<<"$1"' _ "$WA"
  check 'web-app-e2e: no secrets. and no continue-on-error' bash -c '! grep -Eq "secrets\.|continue-on-error" <<<"$1"' _ "$WA"
  for pair in "3:$i_install" "6:$i_seed" "7:$i_build" "8:$i_pwi" "9:$i_pwt"; do
    n="${pair%%:*}"; idx="${pair##*:}"
    [ "$idx" -ge 0 ] || continue
    check "web-app-e2e step $n swallows no failure (|| true, || :, || exit 0, set +e)" \
      bash -c '! grep -Eq "$1" <<<"$2"' _ "$LOOSE_RE" "${STEPS[$idx]}"
  done
else
  bad 'web-app-wiring: steps not checked (no job web-app-e2e)'
fi

echo "# 4. evidence summary needs web-app-e2e"
SUM="$(job_of "$CI" summary)"
sum_needs="$(grep -E '^    needs:[[:space:]]*\[' <<<"$SUM" | head -n 1 | sed -E 's/^[^[]*\[//; s/\].*$//; s/[[:space:]]//g')"
if ! tr ',' '\n' <<<"$sum_needs" | grep -qx 'web-app-e2e'; then
  bad 'web-app-wiring: ci.yml summary needs lacks web-app-e2e'
else
  ok 'ci.yml summary needs contains web-app-e2e'
fi
for j in changes lint typecheck unit scripts-volume build db functions web-e2e; do
  check "ci.yml summary needs still contains $j" bash -c 'tr "," "\n" <<<"$1" | grep -qx "$2"' _ "$sum_needs" "$j"
done
check "ci.yml summary if unchanged: always() && needs.changes.outputs.code == 'true'" \
  grep -Eq "^    if:[[:space:]]*always\(\)[[:space:]]*&&[[:space:]]*needs\.changes\.outputs\.code[[:space:]]*==[[:space:]]*'true'[[:space:]]*$" <<<"$SUM"

echo "# 5. web-e2e builds the console with NEXT_PUBLIC_WP_WEB_APP_URL"
mapfile -d $'\036' -t WE_STEPS < <(all_steps <<<"$WE")
we_build=""
for s in "${WE_STEPS[@]}"; do
  if grep -Eq 'pnpm[[:space:]]+--filter[[:space:]]+@wp/web[[:space:]]+build' <<<"$s"; then we_build="$s"; fi
done
check 'web-e2e: the pnpm --filter @wp/web build step exists' test -n "$we_build"
check 'web-e2e build step env: NEXT_PUBLIC_WP_WEB_APP_URL: http://127.0.0.1:8081' bash -c '
  grep -Eq "^ +env:" <<<"$1" && grep -Eq "^ +NEXT_PUBLIC_WP_WEB_APP_URL:[[:space:]]*[\"'"'"']?http://127\.0\.0\.1:8081[\"'"'"']?[[:space:]]*$" <<<"$1"' _ "$we_build"
n_we_var="$(grep -c 'NEXT_PUBLIC_WP_WEB_APP_URL' <<<"$WE" || true)"
check 'web-e2e: NEXT_PUBLIC_WP_WEB_APP_URL named exactly once in the job' test "$n_we_var" = 1

echo "# 6. one origin: ci.env, pw-web baseURL, web-e2e env (C-3; A1-dup, R1)"
if [ ! -f "$CIENV" ]; then
  bad 'supabase/functions/ci.env found'
else
  n_orig="$(grep -Ec '^WEB_APP_ORIGINS=' "$CIENV" || true)"
  check 'ci.env: exactly one WEB_APP_ORIGINS line' test "$n_orig" = 1
  check 'ci.env: WEB_APP_ORIGINS= is empty (A1-dup, ruling R1)' grep -Eq '^WEB_APP_ORIGINS=[[:space:]]*$' "$CIENV"
  check 'ci.env: names no localhost' bash -c '! grep -q localhost "$1"' _ "$CIENV"
fi
if [ ! -f "$PWWEB" ]; then
  bad 'apps/web/e2e/web-app/playwright.config.ts found'
else
  check "pw-web config: baseURL default is $ORIGIN (WP_WEB_APP_URL ?? '$ORIGIN')" \
    grep -Eq "process\.env\.WP_WEB_APP_URL[[:space:]]*\?\?[[:space:]]*(LOCAL_ORIGIN|'http://127\.0\.0\.1:8081')" "$PWWEB"
  check "pw-web config: LOCAL_ORIGIN is exactly '$ORIGIN'" grep -Eq "^const LOCAL_ORIGIN = 'http://127\.0\.0\.1:8081';" "$PWWEB"
  check 'pw-web config: webServer url is LOCAL_ORIGIN' grep -Eq 'url:[[:space:]]*LOCAL_ORIGIN' "$PWWEB"
  check 'pw-web config: names no localhost' bash -c '! grep -q localhost "$1"' _ "$PWWEB"
  we_val="$(grep -E '^ +NEXT_PUBLIC_WP_WEB_APP_URL:' <<<"$WE" | head -n 1 | sed -E "s/^[^:]+:[[:space:]]*//; s/[\"' ]//g")"
  check "web-e2e NEXT_PUBLIC_WP_WEB_APP_URL equals the pw-web default ($ORIGIN)" test "$we_val" = "$ORIGIN"
fi
check 'web-app-e2e job names no localhost' bash -c '[ -n "$1" ] && ! grep -q localhost <<<"$1"' _ "$WA"

echo "# 7. Playwright configs (T1; approved L-1 #3)"
if [ ! -f "$PWCON" ]; then
  bad 'apps/web/playwright.config.ts found'
else
  check "console config: chromium project carries testIgnore: /\\/web-app\\//" \
    grep -Eq "name:[[:space:]]*'chromium'.*testIgnore:[[:space:]]*/\\\\/web-app\\\\//" "$PWCON"
fi
if [ -f "$PWWEB" ]; then
  check 'pw-web config: junit reporter writes junit-web-app-e2e.xml' grep -q "junit-web-app-e2e.xml" "$PWWEB"
  check "pw-web config: globalTeardown '../global-teardown.ts'" grep -Eq "globalTeardown:[[:space:]]*'\.\./global-teardown\.ts'" "$PWWEB"
  check "pw-web config: webServer runs 'pnpm serve:web-app' from the repo root" bash -c '
    grep -Eq "command:[[:space:]]*'"'"'pnpm serve:web-app'"'"'" "$1" && grep -Eq "cwd:[[:space:]]*REPO_ROOT" "$1"' _ "$PWWEB"
  check "pw-web config: traces off on hosted targets (local ? 'retain-on-failure' : 'off')" \
    grep -Eq "trace:[[:space:]]*local[[:space:]]*\?[[:space:]]*'retain-on-failure'[[:space:]]*:[[:space:]]*'off'" "$PWWEB"
  for p in "web-app-chromium:Pixel 7" "web-app-webkit:iPad (gen 7)" "web-app-desktop:Desktop Chrome"; do
    name="${p%%:*}"; dev="${p#*:}"
    check "pw-web config: project $name uses devices['$dev']" \
      grep -Fq "name: '$name', use: { ...devices['$dev']" "$PWWEB"
  done
  check "pw-web config: project web-app-setup (hosted only)" grep -Fq "name: 'web-app-setup'" "$PWWEB"
fi

if [ "$fail" -ne 0 ]; then echo "web-app-wiring: FAILURES"; exit 1; fi
echo "web-app-wiring: all checks passed"
