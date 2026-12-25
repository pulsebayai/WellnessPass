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
# S13 (plan S13, spec §4.5 steps 0–7, C-4, T8, OD-6; ruling R13). Fixtures __fixtures__/web-app-wiring/*.main.yml are
# main's deploy.yml / regression.yml at ce9f071 (before S13); S13 only adds lines to both files.
# deploy.yml, job `deploy`:
#   8. step 0 = the job's FIRST step (before checkout and `db push`), one `run:` script, no `if:`, no
#      continue-on-error, no `${{` inside its run; env maps WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }},
#      VERCEL_WEB_APP_PROJECT_ID: ${{ secrets.VERCEL_WEB_APP_PROJECT_ID }} and
#      VERCEL_WEB_APP_BYPASS: ${{ secrets.VERCEL_WEB_APP_BYPASS }} (step or job env). Behaviour (the run script executed
#      with `bash -e`, env -i, only TARGET + the three values): every target with valid values exits 0; it exits
#      non-zero printing `web-app config missing for <target>: <VAR>` when WEB_APP_ORIGIN is empty or not an exact https
#      origin (`^https://[a-z0-9-]+(\.[a-z0-9-]+)+$`), when VERCEL_WEB_APP_PROJECT_ID is empty, and (dev/staging only)
#      when VERCEL_WEB_APP_BYPASS is empty; prod without a bypass passes. No planted value ever reaches stdout, stderr or
#      $GITHUB_STEP_SUMMARY.
#   9. exactly one line `supabase secrets set WEB_APP_ORIGINS="$WEB_APP_ORIGIN" --remote="$PROJECT_REF"`, after every
#      `supabase functions deploy` line and before the "Seed fixtures" step; its step maps WEB_APP_ORIGIN from
#      vars.WEB_APP_ORIGIN (step or job env).
#  10. the console step "Web (Vercel)" env has exactly `NEXT_PUBLIC_WP_WEB_APP_URL: ${{ vars.WEB_APP_ORIGIN }}` (the
#      only NEXT_PUBLIC_WP_WEB_APP_URL in deploy.yml).
#  11. exactly one step runs `pnpm build:web-app`: after "Web (Vercel)", before "Mobile JS update (EAS Update)", no
#      `if:`, no working-directory, no `${{` in its run; env EXPO_PUBLIC_SUPABASE_URL: ${{ vars.SUPABASE_URL }},
#      EXPO_PUBLIC_SUPABASE_ANON_KEY: ${{ vars.SUPABASE_ANON_KEY }}, EXPO_PUBLIC_SENTRY_DSN: ${{ vars.SENTRY_DSN_MOBILE }},
#      EXPO_PUBLIC_WP_ENV: ${{ env.TARGET }}, VERCEL_TOKEN / VERCEL_ORG_ID from secrets, VERCEL_PROJECT_ID:
#      ${{ secrets.VERCEL_WEB_APP_PROJECT_ID }}; never the console's secrets.VERCEL_PROJECT_ID, a service/secret key,
#      WP_WEB or EXPO_PUBLIC_WP_SCAN_HOOK. Behaviour (stubs for pnpm/npx/curl on PATH): `pnpm build:web-app` runs before
#      exactly one `npx --yes vercel@<console's pinned version> deploy --prebuilt … --token …`, which carries `--prod`
#      on prod only; no `vercel build` (the output is ours, prebuilt).
#  12. every `vercel@<v>` in deploy.yml is the same pinned version; deploy.yml names no WP_WEB; no line echoes the
#      web-app project id or bypass; deploy.yml still holds every line of main's deploy.yml, in order.
# regression.yml, job `suite`:
#  13. step "Web-app CORS against hosted" is the step right after "Functions + Auth settings against hosted";
#      `if: ${{ !cancelled() && env.TARGET != 'prod' }}`; env WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }} and
#      SUPABASE_SERVICE_ROLE_KEY: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}; run exactly `deno test --allow-all
#      --reporter=junit --junit-path=test-results/junit-functions-cors.xml supabase/tests/functions/cors-functions.test.ts`;
#      the only step naming cors-functions; the functions step's run line is byte-equal to main's (I-2).
#  14. step "Playwright WebKit for the web app" right after the existing chromium install step, no `if:`, run
#      `pnpm --filter @wp/web exec playwright install --with-deps webkit` (the pw-web projects include WebKit).
#  15. exactly three steps run `-c e2e/web-app/playwright.config.ts`, each `pnpm --filter @wp/web exec playwright test -c
#      e2e/web-app/playwright.config.ts …`, env WP_WEB_APP_URL and WEB_APP_ORIGIN both ${{ vars.WEB_APP_ORIGIN }}:
#      "Web-app smoke (prod)" right after "Smoke (prod)", `if: ${{ !cancelled() && env.TARGET == 'prod' }}`,
#      `--grep @smoke --no-deps`, no FIXTURE_PIN, service key or bypass; "Web-app e2e (dev) against deployed web app"
#      right after "Web e2e (full) against deployed URL", `if: ${{ !cancelled() && env.TARGET == 'dev' }}`,
#      `--grep "@hosted|@dev-write"`, env + VERCEL_WEB_APP_BYPASS: ${{ secrets.VERCEL_WEB_APP_BYPASS }}, FIXTURE_PIN:
#      ${{ secrets.FIXTURE_PIN }}, SUPABASE_SERVICE_ROLE_KEY: ${{ env.TARGET == 'dev' && secrets.SUPABASE_SERVICE_ROLE_KEY
#      || '' }}; "Web-app e2e (staging) against deployed web app" right after the dev one, `if: ${{ !cancelled() &&
#      env.TARGET == 'staging' }}`, `--grep @hosted` (no @dev-write, no --no-deps), env + bypass + FIXTURE_PIN, no
#      service key.
#  16. R13: "Smoke (prod)" and "Web e2e (full) against deployed URL" each hold exactly one line
#      `WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }}`; apart from it (and the `env:` line Smoke (prod) needs) each step is
#      byte-equal to main's.
#  17. regression.yml names no WP_WEB and no EXPO_PUBLIC_WP_SCAN_HOOK and still holds every line of main's file, in order
#      (new steps only, no existing line changed).
# S15d (ruling R39, spec §4.5 "Secret scope in the deploy job"; owner-approved edit of case 12, 24 Dec):
#  12. (edited) the "additions only" subsequence excludes exactly main's three job-level secret lines.
#  18. the deploy job env holds only TARGET and PROJECT_REF; SUPABASE_ACCESS_TOKEN is in the step env of exactly
#      "Database migrations + Edge Functions" and "Web-app origin for the functions (CORS)", SUPABASE_DB_PASSWORD of
#      exactly the first, PIN_LOGIN_FORWARD_SECRET of exactly the first and "Web (Vercel)", each with its
#      `${{ secrets.<NAME> }}` expression; "Web app (Vercel, prebuilt)" keeps exactly its S13 env; no step's run
#      references one of the three without it in its own env; every step running the supabase CLI holds the access
#      token; "Database migrations + Edge Functions" and "Web (Vercel)" are otherwise unchanged.
# maint 14-deploy-hardening C1 (architect ruling 25 Dec, owner default; sdlc/maint/14-deploy-hardening.md):
#  21. deploy.yml step 0 refuses a VERCEL_WEB_APP_PROJECT_ID that is not `^prj_[A-Za-z0-9]+$` on every target, after
#      the empty check (an empty id still prints "missing", never "invalid"), with exactly the fixed line
#      `::error::web-app config invalid for <target>: VERCEL_WEB_APP_PROJECT_ID (expected prj_ + letters/digits)`,
#      a non-zero exit and no planted value; a valid id exits 0 on every target. Case 8's planted id loses its inner `_`
#      (approved aligned edit).
# maint 14-deploy-hardening C2 (architect ruling 25 Dec, owner default; sdlc/maint/14-deploy-hardening.md):
#  22. the console step "Web (Vercel)" fails closed, additions only and no pipefail: the line right after
#      `vercel deploy … | tee /tmp/vercel.txt` is exactly
#      `[ "${PIPESTATUS[0]}" -eq 0 ] || { echo "::error::Web deploy: vercel deploy failed"; exit 1; }`, the line right after
#      `url=…` exactly `[ -n "$url" ] || { echo "::error::Web deploy: no deployment URL captured"; exit 1; }`. Behaviour
#      (stubs as case 19, every target): deploy exits 1 (with or without a URL) → non-zero + the deploy ::error::; exit 0
#      without a URL → exit 1 + the no-URL ::error::; in both: no "Deployed " summary line, no alias API call, no value
#      printed; URL printed → exit 0 + "Deployed <url>". Case 18's R39 byte-equality excludes these two lines
#      (approved aligned edit).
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

# =====================================================================================================================
# S13: deploy.yml + regression.yml (cases 8–17 in the header)
DEPLOY_WF="$ROOT/.github/workflows/deploy.yml"
REG_WF="$ROOT/.github/workflows/regression.yml"
FIX13="$ROOT/scripts/tests/__fixtures__/web-app-wiring"
HTTPS_ORIGIN_ERE='^https://[a-z0-9-]+(\.[a-z0-9-]+)+$'
# Index of the step (array STEPS) whose `name:` is exactly $1; -1 if none, -2 if more than one.
named_step() {
  local want="$1" i found=-1 n
  for i in "${!STEPS[@]}"; do
    n="$(grep -E '^      (- )?name:' <<<"${STEPS[$i]}" | head -n 1 | sed -E 's/^      (- )?name:[[:space:]]*//; s/[[:space:]]+$//')"
    n="${n#\'}"; n="${n%\'}"; n="${n#\"}"; n="${n%\"}"
    if [ "$n" = "$want" ]; then
      if [ "$found" -ge 0 ]; then echo -2; return; fi
      found=$i
    fi
  done
  echo "$found"
}
# The shell script of a step: the indented block after `run: |` (dedented), or the one-line `run:` value.
run_of() {
  awk '
    /^        run:[[:space:]]*\|[-+]?[[:space:]]*$/ { inrun = 1; ind = -1; next }
    /^        run:[[:space:]]*[^|[:space:]]/ { sub(/^        run:[[:space:]]*/, ""); print; exit }
    inrun {
      if ($0 ~ /^[[:space:]]*$/) { print ""; next }
      match($0, /^ */); n = RLENGTH
      if (ind < 0) ind = n
      if (n < ind) { inrun = 0; next }
      print substr($0, ind + 1)
    }
  ' <<<"$1"
}
# Env mapping line `VAR: <expr>` (exact, optional quotes around the expression) in text $3.
maps() { grep -Eq "^[[:space:]]+$1:[[:space:]]*[\"']?$2[\"']?[[:space:]]*\$" <<<"$3"; }
esc() { sed -E 's/[][\.*^$(){}|+?\\/]/\\&/g' <<<"$1"; }
# A step block without blank lines and step-level comments (`^ {0,6}#`: a comment between two steps belongs to
# whichever block precedes it, so inserting a step may move it); comments inside a run (deeper) stay.
norm() { grep -Ev '^[[:space:]]*$|^ {0,6}#' <<<"$1" || true; }
# Non-comment lines of file $1 matching fixed string $2.
count_code() { grep -Ev '^[[:space:]]*#' "$1" | grep -cF -- "$2" || true; }
# Every line of file $1 appears in file $2 in the same order (additions only).
subsequence() {
  awk 'NR == FNR { want[++n] = $0; next } i < n && $0 == want[i + 1] { i++ } END { exit !(i == n) }' "$1" "$2"
}

echo "# 8. deploy.yml step 0: web-app precheck (spec §4.5 step 0, C-4)"
DJ="$(job_of "$DEPLOY_WF" deploy)"
DJ_ENV="$(awk '/^    env:[[:space:]]*$/ { e = 1; next } e && /^    [^ ]/ { e = 0 } e' <<<"$DJ")"
mapfile -d $'\036' -t STEPS < <(all_steps <<<"$DJ")
i_pre=$(only_step 'web-app config missing for')
if [ "$i_pre" -lt 0 ]; then
  bad "deploy.yml: no single step prints \"web-app config missing for <target>: <VAR>\" (step 0 missing; index $i_pre)"
else
  PRE="${STEPS[$i_pre]}"
  check 'deploy.yml step 0 is the first step of the deploy job (before checkout and db push)' test "$i_pre" = 0
  check 'deploy.yml step 0 has no if: (runs on every target) and no continue-on-error' \
    bash -c '! grep -Eq "^ +(- )?(if|continue-on-error):" <<<"$1"' _ "$PRE"
  PRE_RUN="$(run_of "$PRE")"
  check 'deploy.yml step 0 has a run script' test -n "$PRE_RUN"
  check 'deploy.yml step 0 run script holds no ${{ }} (values only through env)' bash -c '! grep -Fq "\${{" <<<"$1"' _ "$PRE_RUN"
  for m in 'WEB_APP_ORIGIN:\$\{\{ vars\.WEB_APP_ORIGIN \}\}' \
           'VERCEL_WEB_APP_PROJECT_ID:\$\{\{ secrets\.VERCEL_WEB_APP_PROJECT_ID \}\}' \
           'VERCEL_WEB_APP_BYPASS:\$\{\{ secrets\.VERCEL_WEB_APP_BYPASS \}\}'; do
    var="${m%%:*}"; expr="${m#*:}"
    check "deploy.yml step 0 env (step or job) maps $var: \${{ ${expr//\\/} }}" \
      bash -c 'maps(){ grep -Eq "^[[:space:]]+$1:[[:space:]]*[\"'"'"']?$2[\"'"'"']?[[:space:]]*\$" <<<"$3"; }; maps "$1" "$2" "$3" || maps "$1" "$2" "$4"' \
      _ "$var" "$expr" "$PRE" "$DJ_ENV"
  done
  T13="$(mktemp -d)"
  PLANT_PRJ='prj_planted7f3aZq1'   # maint 14-deploy-hardening C1 (approved aligned edit): no `_` after prj_ (case 21 rule)
  PLANT_BYP='bypass_planted_9q2Xw4'
  GOOD_ORIGIN='https://wellnesspass-app-dev.vercel.app'
  # run_pre <target> <origin> <project id> <bypass> → sets PRE_RC, PRE_OUT
  run_pre() {
    : > "$T13/summary.md"
    PRE_OUT="$(cd "$T13" && env -i PATH="$PATH" HOME="$T13" TARGET="$1" WEB_APP_ORIGIN="$2" VERCEL_WEB_APP_PROJECT_ID="$3" \
      VERCEL_WEB_APP_BYPASS="$4" GITHUB_STEP_SUMMARY="$T13/summary.md" GITHUB_OUTPUT="$T13/out" GITHUB_ENV="$T13/env" \
      bash --noprofile --norc -e -c "$PRE_RUN" 2>&1)"
    PRE_RC=$?
    PRE_OUT="$PRE_OUT$(cat "$T13/summary.md" "$T13/out" "$T13/env" 2>/dev/null)"
  }
  for tgt in dev staging prod; do
    byp="$PLANT_BYP"; [ "$tgt" = prod ] && byp=''
    run_pre "$tgt" "https://wellnesspass-app-$tgt.vercel.app" "$PLANT_PRJ" "$byp"
    check "step 0 ($tgt, valid config$([ -z "$byp" ] && echo ', no bypass')) exits 0 and prints no value" bash -c '[ "$1" = 0 ] && ! grep -q planted <<<"$2"' _ "$PRE_RC" "$PRE_OUT"
  done
  for bad_origin in '' 'http://wellnesspass-app-dev.vercel.app' 'https://wellnesspass-app-dev.vercel.app/' \
                    'https://WellnessPass-app-dev.vercel.app' 'https://*.vercel.app' 'https://localhost' \
                    'https://a-planted.example,https://b-planted.example' \
                    'https://planted-origin.example/path'; do
    run_pre dev "$bad_origin" "$PLANT_PRJ" "$PLANT_BYP"
    check "step 0 (dev, WEB_APP_ORIGIN='$bad_origin') fails with \"web-app config missing for dev: WEB_APP_ORIGIN\", no value printed" \
      bash -c '[ "$1" != 0 ] && grep -Fq "web-app config missing for dev: WEB_APP_ORIGIN" <<<"$2" && ! grep -Eq "planted|wellnesspass-app-dev" <<<"$2"' _ "$PRE_RC" "$PRE_OUT"
  done
  for tgt in dev staging prod; do
    run_pre "$tgt" "$GOOD_ORIGIN" '' "$PLANT_BYP"
    check "step 0 ($tgt, VERCEL_WEB_APP_PROJECT_ID empty) fails with \"web-app config missing for $tgt: VERCEL_WEB_APP_PROJECT_ID\"" \
      bash -c '[ "$1" != 0 ] && grep -Fq "web-app config missing for $3: VERCEL_WEB_APP_PROJECT_ID" <<<"$2" && ! grep -q planted <<<"$2"' _ "$PRE_RC" "$PRE_OUT" "$tgt"
  done
  for tgt in dev staging; do
    run_pre "$tgt" "$GOOD_ORIGIN" "$PLANT_PRJ" ''
    check "step 0 ($tgt, VERCEL_WEB_APP_BYPASS empty) fails with \"web-app config missing for $tgt: VERCEL_WEB_APP_BYPASS\"" \
      bash -c '[ "$1" != 0 ] && grep -Fq "web-app config missing for $3: VERCEL_WEB_APP_BYPASS" <<<"$2" && ! grep -q planted <<<"$2"' _ "$PRE_RC" "$PRE_OUT" "$tgt"
  done
  run_pre prod "$GOOD_ORIGIN" "$PLANT_PRJ" ''
  check 'step 0 (prod, no bypass) exits 0 (prod web app is public, OD-1)' test "$PRE_RC" = 0
  run_pre prod '' '' ''
  check 'step 0 (prod, nothing set) fails and names a missing variable, never a value' \
    bash -c '[ "$1" != 0 ] && grep -Eq "web-app config missing for prod: (WEB_APP_ORIGIN|VERCEL_WEB_APP_PROJECT_ID)" <<<"$2"' _ "$PRE_RC" "$PRE_OUT"
  rm -rf "$T13"
fi

echo "# 9. deploy.yml: WEB_APP_ORIGINS function secret after the functions, before the seeds (§4.5 step 3)"
SET_RE='supabase[[:space:]]+secrets[[:space:]]+set[[:space:]]+WEB_APP_ORIGINS="\$WEB_APP_ORIGIN"[[:space:]]+--remote="\$PROJECT_REF"'
n_set="$(grep -Ec -- "$SET_RE" "$DEPLOY_WF" || true)"
check 'deploy.yml: exactly one `supabase secrets set WEB_APP_ORIGINS="$WEB_APP_ORIGIN" --remote="$PROJECT_REF"` line' test "$n_set" = 1
n_orig_any="$(count_code "$DEPLOY_WF" WEB_APP_ORIGINS)"
check 'deploy.yml: WEB_APP_ORIGINS named on that one line only' test "$n_orig_any" = 1
set_line="$(grep -En -- "$SET_RE" "$DEPLOY_WF" | head -n 1 | cut -d: -f1)"
last_fn="$(grep -En 'supabase[[:space:]]+functions[[:space:]]+deploy' "$DEPLOY_WF" | tail -n 1 | cut -d: -f1)"
seed_line="$(grep -En '^      - name:[[:space:]]*Seed fixtures' "$DEPLOY_WF" | head -n 1 | cut -d: -f1)"
check 'deploy.yml: the WEB_APP_ORIGINS line comes after every supabase functions deploy line' test "${set_line:-0}" -gt "${last_fn:-999999}"
check 'deploy.yml: the WEB_APP_ORIGINS line comes before the "Seed fixtures" step' test "${set_line:-999999}" -lt "${seed_line:-0}"
i_set=$(only_step "$SET_RE")
if [ "$i_set" -ge 0 ]; then
  check 'deploy.yml: the WEB_APP_ORIGINS step maps WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }} (step or job env)' bash -c '
    grep -Eq "^[[:space:]]+WEB_APP_ORIGIN:[[:space:]]*\\\$\{\{ vars\.WEB_APP_ORIGIN \}\}[[:space:]]*$" <<<"$1$2"' _ "${STEPS[$i_set]}" "$DJ_ENV"
fi

echo "# 10. deploy.yml console step: NEXT_PUBLIC_WP_WEB_APP_URL (§4.5 step 5)"
i_web=$(named_step 'Web (Vercel)')
if [ "$i_web" -lt 0 ]; then
  bad 'deploy.yml: step "Web (Vercel)" found once'
else
  check 'deploy.yml "Web (Vercel)" env: NEXT_PUBLIC_WP_WEB_APP_URL: ${{ vars.WEB_APP_ORIGIN }}' \
    maps NEXT_PUBLIC_WP_WEB_APP_URL '\$\{\{ vars\.WEB_APP_ORIGIN \}\}' "${STEPS[$i_web]}"
fi
n_nwa="$(count_code "$DEPLOY_WF" NEXT_PUBLIC_WP_WEB_APP_URL)"
check 'deploy.yml names NEXT_PUBLIC_WP_WEB_APP_URL exactly once' test "$n_nwa" = 1

echo "# 11. deploy.yml web-app build + prebuilt deploy (§4.5 step 6)"
i_wa=$(only_step 'pnpm[[:space:]]+build:web-app')
i_eas=$(named_step 'Mobile JS update (EAS Update)')
CON_VER="$(grep -Eo 'vercel@[0-9]+\.[0-9]+\.[0-9]+' <<<"${STEPS[$i_web]:-}" | head -n 1)"
if [ "$i_wa" -lt 0 ]; then
  bad "deploy.yml: exactly one step runs pnpm build:web-app (index $i_wa)"
else
  WAS="${STEPS[$i_wa]}"
  ok 'deploy.yml: one step runs pnpm build:web-app'
  check 'deploy.yml web-app step comes after "Web (Vercel)" and before "Mobile JS update (EAS Update)"' \
    test "$i_web" -ge 0 -a "$i_eas" -ge 0 -a "$i_wa" -gt "$i_web" -a "$i_wa" -lt "$i_eas"
  check 'deploy.yml web-app step: no if:, no working-directory, no continue-on-error' \
    bash -c '! grep -Eq "^ +(- )?(if|working-directory|continue-on-error):" <<<"$1"' _ "$WAS"
  for m in 'EXPO_PUBLIC_SUPABASE_URL:\$\{\{ vars\.SUPABASE_URL \}\}' \
           'EXPO_PUBLIC_SUPABASE_ANON_KEY:\$\{\{ vars\.SUPABASE_ANON_KEY \}\}' \
           'EXPO_PUBLIC_SENTRY_DSN:\$\{\{ vars\.SENTRY_DSN_MOBILE \}\}' \
           'EXPO_PUBLIC_WP_ENV:\$\{\{ env\.TARGET \}\}' \
           'VERCEL_TOKEN:\$\{\{ secrets\.VERCEL_TOKEN \}\}' \
           'VERCEL_ORG_ID:\$\{\{ secrets\.VERCEL_ORG_ID \}\}' \
           'VERCEL_PROJECT_ID:\$\{\{ secrets\.VERCEL_WEB_APP_PROJECT_ID \}\}'; do
    var="${m%%:*}"; expr="${m#*:}"
    check "deploy.yml web-app step env: $var: \${{ ${expr//\\/} }}" maps "$var" "$expr" "$WAS"
  done
  check 'deploy.yml web-app step: never the console project (secrets.VERCEL_PROJECT_ID), a service/secret key or a DB credential' \
    bash -c '! grep -Eq "secrets\.VERCEL_PROJECT_ID([^A-Z_]|$)|SERVICE_ROLE|SECRET_KEY|sb_secret_|DB_PASSWORD|DEV_DB_URL" <<<"$1"' _ "$WAS"
  check 'deploy.yml web-app step names neither WP_WEB nor EXPO_PUBLIC_WP_SCAN_HOOK (the build script sets both, T2)' \
    bash -c '! grep -Eq "(^|[^A-Za-z0-9_])WP_WEB([^A-Za-z0-9_]|$)|EXPO_PUBLIC_WP_SCAN_HOOK" <<<"$1"' _ "$WAS"
  WA_RUN="$(run_of "$WAS")"
  check 'deploy.yml web-app step run script holds no ${{ }} (values only through env)' bash -c '[ -n "$1" ] && ! grep -Fq "\${{" <<<"$1"' _ "$WA_RUN"
  check "deploy.yml web-app step deploys with the console's pinned vercel version (${CON_VER:-none})" \
    bash -c '[ -n "$2" ] && grep -Eq "npx[[:space:]]+--yes[[:space:]]+$2[[:space:]]+deploy[[:space:]]+--prebuilt" <<<"$1"' _ "$WA_RUN" "$(esc "$CON_VER")"
  # Behaviour: stubs for pnpm / npx / curl log their arguments; nothing reaches Vercel.
  T13="$(mktemp -d)"; mkdir -p "$T13/bin" "$T13/work"
  for b in pnpm npx curl; do
    cat > "$T13/bin/$b" <<STUB
#!/usr/bin/env bash
printf '%s\n' "$b \$*" >> "$T13/calls.log"
case "\$*" in *" deploy "*|*" deploy") echo "https://wellnesspass-app-planted-x1.vercel.app" ;; esac
[ "$b" = curl ] && echo '{"id":"dpl_planted"}'
if [ "$b" = pnpm ] && [ "\$1" = build:web-app ]; then mkdir -p .vercel/output/static && echo '<!doctype html>' > .vercel/output/static/index.html && echo '{"version":3}' > .vercel/output/config.json; fi
exit 0
STUB
    chmod +x "$T13/bin/$b"
  done
  for tgt in dev staging prod; do
    : > "$T13/calls.log"; : > "$T13/summary.md"; rm -rf "$T13/work/.vercel"
    (cd "$T13/work" && env -i PATH="$T13/bin:$PATH" HOME="$T13" TARGET="$tgt" VERCEL_TOKEN=tok_planted VERCEL_ORG_ID=team_planted \
      VERCEL_PROJECT_ID=prj_planted EXPO_PUBLIC_SUPABASE_URL=https://abcdefghijklmnopqrst.supabase.co \
      EXPO_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_planted EXPO_PUBLIC_SENTRY_DSN= EXPO_PUBLIC_WP_ENV="$tgt" \
      GITHUB_STEP_SUMMARY="$T13/summary.md" GITHUB_SHA=0000000 GITHUB_WORKSPACE="$T13/work" bash --noprofile --norc -e -c "$WA_RUN" >/dev/null 2>&1)
    rc=$?
    calls="$(cat "$T13/calls.log")"
    check "web-app step ($tgt, stubbed): exits 0" test "$rc" = 0
    b_line="$(grep -n '^pnpm build:web-app' <<<"$calls" | head -n 1 | cut -d: -f1)"
    deploys="$(grep -E "^npx --yes $(esc "${CON_VER:-vercel@none}") deploy --prebuilt" <<<"$calls" || true)"
    d_line="$(grep -nE "^npx --yes $(esc "${CON_VER:-vercel@none}") deploy --prebuilt" <<<"$calls" | head -n 1 | cut -d: -f1)"
    check "web-app step ($tgt): pnpm build:web-app runs before exactly one vercel deploy --prebuilt" \
      bash -c '[ -n "$1" ] && [ -n "$2" ] && [ "$1" -lt "$2" ] && [ "$(grep -c . <<<"$3")" = 1 ]' _ "${b_line:-}" "${d_line:-}" "$deploys"
    check "web-app step ($tgt): the deploy passes --token from VERCEL_TOKEN" grep -Eq -- '--token[= ]tok_planted' <<<"$deploys"
    if [ "$tgt" = prod ]; then
      check 'web-app step (prod): the deploy carries --prod' grep -Eq -- '(^| )--prod( |$)' <<<"$deploys"
    else
      check "web-app step ($tgt): no vercel call carries --prod" bash -c '! grep -E "^npx .*vercel@" <<<"$1" | grep -Eq -- "(^| )--prod( |\$)"' _ "$calls"
    fi
    check "web-app step ($tgt): no vercel build (the output is prebuilt by build:web-app)" \
      bash -c '! grep -Eq "^npx .*vercel@[^ ]+ build( |$)" <<<"$1"' _ "$calls"
  done
  rm -rf "$T13"
fi

echo "# 12. deploy.yml: one pinned vercel version, no WP_WEB, no echoed web-app secret, additions only"
vers="$(grep -Eo 'vercel@[^[:space:]]+' "$DEPLOY_WF" | sort -u)"
check "deploy.yml: every vercel@ is the same pinned x.y.z version (got: $(tr '\n' ' ' <<<"$vers"))" \
  bash -c '[ "$(grep -c . <<<"$1")" = 1 ] && grep -Eqx "vercel@[0-9]+\.[0-9]+\.[0-9]+" <<<"$1"' _ "$vers"
check 'deploy.yml names no WP_WEB' bash -c '! grep -Eq "(^|[^A-Za-z0-9_])WP_WEB([^A-Za-z0-9_]|$)" "$1"' _ "$DEPLOY_WF"
check 'deploy.yml: no echo/printf/tee of $VERCEL_WEB_APP_PROJECT_ID or $VERCEL_WEB_APP_BYPASS' \
  bash -c '! grep -E "(echo|printf|tee)" "$1" | grep -Eq "\\\$\{?VERCEL_WEB_APP_(PROJECT_ID|BYPASS)"' _ "$DEPLOY_WF"
# Owner-approved edit (24 Dec ~09:45 IST, S15d, ruling R39): main's three job-level secret lines move to their step
# envs, so they are excluded here; case 18 pins where they go. The fixture stays byte-equal to main.
check "deploy.yml still holds every line of main's deploy.yml except the three R39 job-level secret lines, in order (additions and R39 moves only)" \
  subsequence <(grep -vxF -e '      SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}' \
                       -e '      SUPABASE_DB_PASSWORD: ${{ secrets.SUPABASE_DB_PASSWORD }}' \
                       -e '      PIN_LOGIN_FORWARD_SECRET: ${{ secrets.PIN_LOGIN_FORWARD_SECRET }}' "$FIX13/deploy.main.yml") "$DEPLOY_WF"

echo "# 13. regression.yml: Web-app CORS against hosted (own step, I-2)"
RJ="$(job_of "$REG_WF" suite)"
mapfile -d $'\036' -t STEPS < <(all_steps <<<"$RJ")
FIX_RJ="$(job_of "$FIX13/regression.main.yml" suite)"
mapfile -d $'\036' -t FIX_STEPS < <(all_steps <<<"$FIX_RJ")
i_fn=$(named_step 'Functions + Auth settings against hosted')
i_cors=$(named_step 'Web-app CORS against hosted')
CORS_CMD='deno test --allow-all --reporter=junit --junit-path=test-results/junit-functions-cors.xml supabase/tests/functions/cors-functions.test.ts'
if [ "$i_cors" -lt 0 ]; then
  bad "regression.yml: step \"Web-app CORS against hosted\" found once (index $i_cors)"
else
  C="${STEPS[$i_cors]}"
  check 'regression.yml CORS step is the step right after "Functions + Auth settings against hosted"' test "$i_fn" -ge 0 -a "$i_cors" -eq $((i_fn + 1))
  check "regression.yml CORS step: if: \${{ !cancelled() && env.TARGET != 'prod' }}" \
    grep -Eq "^        if:[[:space:]]*\\\$\{\{ !cancelled\(\) && env\.TARGET != 'prod' \}\}[[:space:]]*$" <<<"$C"
  check 'regression.yml CORS step env: WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }}' maps WEB_APP_ORIGIN '\$\{\{ vars\.WEB_APP_ORIGIN \}\}' "$C"
  check 'regression.yml CORS step env: SUPABASE_SERVICE_ROLE_KEY: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}' \
    maps SUPABASE_SERVICE_ROLE_KEY '\$\{\{ secrets\.SUPABASE_SERVICE_ROLE_KEY \}\}' "$C"
  check "regression.yml CORS step run is exactly: $CORS_CMD" test "$(run_of "$C")" = "$CORS_CMD"
fi
n_cors="$(count_code "$REG_WF" cors-functions)"
check 'regression.yml names cors-functions on exactly one line (the new step; the l.70 list is untouched)' test "$n_cors" = 1
fi_fix=-1
for i in "${!FIX_STEPS[@]}"; do grep -q 'name: Functions + Auth settings against hosted' <<<"${FIX_STEPS[$i]}" && fi_fix=$i; done
check "regression.yml \"Functions + Auth settings against hosted\" step is byte-equal to main's (I-2)" \
  bash -c '[ "$1" -ge 0 ] && [ "$2" -ge 0 ] && [ "$3" = "$4" ]' _ "$i_fn" "$fi_fix" "$(norm "${STEPS[$i_fn]:-}")" "$(norm "${FIX_STEPS[$fi_fix]:-x}")"

echo "# 14. regression.yml: WebKit for the web-app projects"
i_chr=$(only_step 'playwright[[:space:]]+install[[:space:]]+--with-deps[[:space:]]+chromium[[:space:]]*$')
i_wk=$(named_step 'Playwright WebKit for the web app')
if [ "$i_wk" -lt 0 ]; then
  bad "regression.yml: step \"Playwright WebKit for the web app\" found once (index $i_wk)"
else
  W="${STEPS[$i_wk]}"
  check 'regression.yml WebKit step is right after the existing chromium install step' test "$i_chr" -ge 0 -a "$i_wk" -eq $((i_chr + 1))
  check 'regression.yml WebKit step has no if:' bash -c '! grep -Eq "^ +(- )?if:" <<<"$1"' _ "$W"
  check 'regression.yml WebKit step run: pnpm --filter @wp/web exec playwright install --with-deps webkit' \
    test "$(run_of "$W")" = 'pnpm --filter @wp/web exec playwright install --with-deps webkit'
fi

echo "# 15. regression.yml: web-app Playwright steps per target (spec T8)"
n_wapw="$(steps_count=0; for s in "${STEPS[@]}"; do grep -q 'e2e/web-app/playwright\.config\.ts' <<<"$s" && steps_count=$((steps_count + 1)); done; echo "$steps_count")"
check 'regression.yml: exactly three steps run -c e2e/web-app/playwright.config.ts' test "$n_wapw" = 3
PW='pnpm --filter @wp/web exec playwright test -c e2e/web-app/playwright.config.ts'
i_sp=$(named_step 'Smoke (prod)')
i_full=$(named_step 'Web e2e (full) against deployed URL')
i_wp=$(named_step 'Web-app smoke (prod)')
i_wd=$(named_step 'Web-app e2e (dev) against deployed web app')
i_ws=$(named_step 'Web-app e2e (staging) against deployed web app')
# check_wa <label> <index> <after-index> <if-target-cmp> <grep args> <bypass 1|0> <fixture pin 1|0> <service key 1|0>
check_wa() {
  local label="$1" i="$2" after="$3" cond="$4" args="$5" byp="$6" pin="$7" key="$8" S
  if [ "$i" -lt 0 ]; then bad "regression.yml: step \"$label\" found once (index $i)"; return; fi
  S="${STEPS[$i]}"
  check "\"$label\" is the step right after step #$after" test "$after" -ge 0 -a "$i" -eq $((after + 1))
  check "\"$label\": if: \${{ !cancelled() && $cond }}" \
    grep -Fxq "        if: \${{ !cancelled() && $cond }}" <<<"$S"
  check "\"$label\" run is exactly: $PW $args" test "$(run_of "$S")" = "$PW $args"
  check "\"$label\" env: WP_WEB_APP_URL: \${{ vars.WEB_APP_ORIGIN }}" maps WP_WEB_APP_URL '\$\{\{ vars\.WEB_APP_ORIGIN \}\}' "$S"
  check "\"$label\" env: WEB_APP_ORIGIN: \${{ vars.WEB_APP_ORIGIN }}" maps WEB_APP_ORIGIN '\$\{\{ vars\.WEB_APP_ORIGIN \}\}' "$S"
  if [ "$byp" = 1 ]; then
    check "\"$label\" env: VERCEL_WEB_APP_BYPASS: \${{ secrets.VERCEL_WEB_APP_BYPASS }}" maps VERCEL_WEB_APP_BYPASS '\$\{\{ secrets\.VERCEL_WEB_APP_BYPASS \}\}' "$S"
  else
    check "\"$label\": no VERCEL_WEB_APP_BYPASS (prod web app is public; no setup project)" bash -c '! grep -q VERCEL_WEB_APP_BYPASS <<<"$1"' _ "$S"
  fi
  if [ "$pin" = 1 ]; then
    check "\"$label\" env: FIXTURE_PIN: \${{ secrets.FIXTURE_PIN }}" maps FIXTURE_PIN '\$\{\{ secrets\.FIXTURE_PIN \}\}' "$S"
  else
    check "\"$label\": no FIXTURE_PIN (smoke signs nobody in)" bash -c '! grep -q FIXTURE_PIN <<<"$1"' _ "$S"
  fi
  if [ "$key" = 1 ]; then
    check "\"$label\" env: SUPABASE_SERVICE_ROLE_KEY: \${{ env.TARGET == 'dev' && secrets.SUPABASE_SERVICE_ROLE_KEY || '' }}" \
      grep -Fxq "          SUPABASE_SERVICE_ROLE_KEY: \${{ env.TARGET == 'dev' && secrets.SUPABASE_SERVICE_ROLE_KEY || '' }}" <<<"$S"
  else
    check "\"$label\": no service key" bash -c '! grep -Eq "SERVICE_ROLE|SECRET_KEY" <<<"$1"' _ "$S"
  fi
  check "\"$label\": no continue-on-error, no WP_WEB, no EXPO_PUBLIC_WP_SCAN_HOOK" \
    bash -c '! grep -Eq "continue-on-error|(^|[^A-Za-z0-9_])WP_WEB([^A-Za-z0-9_]|$)|EXPO_PUBLIC_WP_SCAN_HOOK" <<<"$1"' _ "$S"
}
check_wa 'Web-app smoke (prod)' "$i_wp" "$i_sp" "env.TARGET == 'prod'" '--grep @smoke --no-deps' 0 0 0
check_wa 'Web-app e2e (dev) against deployed web app' "$i_wd" "$i_full" "env.TARGET == 'dev'" '--grep "@hosted|@dev-write"' 1 1 1
check_wa 'Web-app e2e (staging) against deployed web app' "$i_ws" "$i_wd" "env.TARGET == 'staging'" '--grep @hosted' 1 1 0

echo "# 16. R13: WEB_APP_ORIGIN on the two console Playwright steps, nothing else changed"
WAO_LINE='          WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }}'
for name in 'Smoke (prod)' 'Web e2e (full) against deployed URL'; do
  i="$(named_step "$name")"
  fi_=-1
  for j in "${!FIX_STEPS[@]}"; do
    n="$(grep -E '^      (- )?name:' <<<"${FIX_STEPS[$j]}" | head -n 1 | sed -E 's/^      (- )?name:[[:space:]]*//')"
    [ "$n" = "$name" ] && fi_=$j
  done
  if [ "$i" -lt 0 ] || [ "$fi_" -lt 0 ]; then bad "R13: step \"$name\" found once in regression.yml and main's"; continue; fi
  S="${STEPS[$i]}"
  n_line="$(grep -Fxc "$WAO_LINE" <<<"$S" || true)"
  n_any="$(grep -Ev '^[[:space:]]*#' <<<"$S" | grep -c 'WEB_APP_ORIGIN' || true)"
  check "R13: \"$name\" holds exactly one line \`WEB_APP_ORIGIN: \${{ vars.WEB_APP_ORIGIN }}\` (and no other WEB_APP_ORIGIN)" \
    test "$n_line" = 1 -a "$n_any" = 1
  stripped="$(grep -Fxv "$WAO_LINE" <<<"$S")"
  fixed="$(norm "${FIX_STEPS[$fi_]}")"
  if [ "$name" = 'Smoke (prod)' ]; then
    stripped="$(grep -Exv '        env:[[:space:]]*' <<<"$stripped")"
  fi
  stripped="$(norm "$stripped")"
  check "R13: \"$name\" is otherwise byte-equal to main's step" test "$stripped" = "$fixed"
done

echo "# 17. regression.yml: no WP_WEB / scan hook; additions only"
check 'regression.yml names no WP_WEB' bash -c '! grep -Eq "(^|[^A-Za-z0-9_])WP_WEB([^A-Za-z0-9_]|$)" "$1"' _ "$REG_WF"
check 'regression.yml names no EXPO_PUBLIC_WP_SCAN_HOOK' bash -c '! grep -q EXPO_PUBLIC_WP_SCAN_HOOK "$1"' _ "$REG_WF"
check "regression.yml still holds every line of main's regression.yml, in order (new steps only)" \
  subsequence "$FIX13/regression.main.yml" "$REG_WF"

echo "# 18. S15d R39: deploy secrets scoped to the steps that use them"
R39_NAMES=(SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD PIN_LOGIN_FORWARD_SECRET)
mapfile -d $'\036' -t STEPS < <(all_steps <<<"$DJ")
mapfile -d $'\036' -t FIX_DSTEPS < <(all_steps <<<"$(job_of "$FIX13/deploy.main.yml" deploy)")
# Names mapped in a step's own `env:` block (10-space keys under the 8-space `env:`).
step_env_names() {
  awk '/^        env:[[:space:]]*$/ { e = 1; next } e && /^ {0,8}[^ ]/ { e = 0 } e && /^          [A-Za-z_][A-Za-z0-9_]*:/ { sub(/^ +/, ""); sub(/:.*/, ""); print }' <<<"$1"
}
job_env_names="$(grep -E '^      [A-Za-z_][A-Za-z0-9_]*:' <<<"$DJ_ENV" | sed -E 's/^ +//; s/:.*//' | sort | tr '\n' ' ')"
check "deploy job env holds exactly TARGET and PROJECT_REF (got: $job_env_names)" test "$job_env_names" = 'PROJECT_REF TARGET '
for n in "${R39_NAMES[@]}"; do
  check "deploy job env does not name $n" bash -c '! grep -Eq "(^|[^A-Za-z0-9_])$1([^A-Za-z0-9_]|$)" <<<"$2"' _ "$n" "$DJ_ENV"
done
i_db=$(named_step 'Database migrations + Edge Functions')
i_cors=$(named_step 'Web-app origin for the functions (CORS)')
i_webs=$(named_step 'Web (Vercel)')
i_wapp=$(named_step 'Web app (Vercel, prebuilt)')
for pair in "i_db:Database migrations + Edge Functions" "i_cors:Web-app origin for the functions (CORS)" \
            "i_webs:Web (Vercel)" "i_wapp:Web app (Vercel, prebuilt)"; do
  v="${pair%%:*}"; check "R39: step \"${pair#*:}\" found once in deploy.yml" test "${!v}" -ge 0
done
# want[name] = the step indices (sorted, space-separated) whose env must map it.
declare -A want=(
  [SUPABASE_ACCESS_TOKEN]="$(printf '%s\n' "$i_db" "$i_cors" | sort -n | tr '\n' ' ')"
  [SUPABASE_DB_PASSWORD]="$i_db "
  [PIN_LOGIN_FORWARD_SECRET]="$(printf '%s\n' "$i_db" "$i_webs" | sort -n | tr '\n' ' ')"
)
for n in "${R39_NAMES[@]}"; do
  have=""
  for i in "${!STEPS[@]}"; do
    if step_env_names "${STEPS[$i]}" | grep -qx "$n"; then have+="$i "; fi
  done
  check "R39: $n is in the step env of exactly the listed steps (want indices: ${want[$n]}; got: ${have:-none})" test "$have" = "${want[$n]}"
  for i in ${want[$n]}; do
    [ "$i" -ge 0 ] || continue
    check "R39: step $i maps $n: \${{ secrets.$n }} in its own env" \
      bash -c '[ "$(grep -Ec "^          $1:[[:space:]]*\\\$\{\{ secrets\.$1 \}\}[[:space:]]*$" <<<"$2")" = 1 ]' _ "$n" "${STEPS[$i]}"
  done
done
if [ "$i_wapp" -ge 0 ]; then
  wapp_env="$(step_env_names "${STEPS[$i_wapp]}" | sort | tr '\n' ' ')"
  # Approved aligned edit, 25 Dec, fix-forward alias (owner rule 23 Dec: aligned or stricter test edits count as
  # approved): the exact set gains exactly WEB_APP_ORIGIN (public vars. value, not a secret; R39 unaffected), which the
  # alias of the fixed host needs (case 20 pins the line).
  check "R39: \"Web app (Vercel, prebuilt)\" env is exactly its S13 set + WEB_APP_ORIGIN (got: $wapp_env)" \
    test "$wapp_env" = 'EXPO_PUBLIC_SENTRY_DSN EXPO_PUBLIC_SUPABASE_ANON_KEY EXPO_PUBLIC_SUPABASE_URL EXPO_PUBLIC_WP_ENV VERCEL_ORG_ID VERCEL_PROJECT_ID VERCEL_TOKEN WEB_APP_ORIGIN '
fi
if [ "$i_cors" -ge 0 ]; then
  cors_env="$(step_env_names "${STEPS[$i_cors]}" | sort | tr '\n' ' ')"
  check "R39: \"Web-app origin for the functions (CORS)\" env is exactly WEB_APP_ORIGIN + SUPABASE_ACCESS_TOKEN (got: $cors_env)" \
    test "$cors_env" = 'SUPABASE_ACCESS_TOKEN WEB_APP_ORIGIN '
fi
for i in "${!STEPS[@]}"; do
  R="$(run_of "${STEPS[$i]}")"
  [ -n "$R" ] || continue
  envn="$(step_env_names "${STEPS[$i]}")"
  for n in "${R39_NAMES[@]}"; do
    if grep -Ev '^[[:space:]]*#' <<<"$R" | grep -Eq "\\\$\{?$n([^A-Za-z0-9_]|$)"; then
      check "R39: step $i references \$$n and maps it in its own env" bash -c 'grep -qx "$1" <<<"$2"' _ "$n" "$envn"
    fi
  done
  if grep -Ev '^[[:space:]]*#' <<<"$R" | grep -Eq '(^|[;&|(][[:space:]]*|[[:space:]])supabase[[:space:]]+[a-z]'; then
    check "R39: step $i runs the supabase CLI and maps SUPABASE_ACCESS_TOKEN in its own env" \
      bash -c 'grep -qx SUPABASE_ACCESS_TOKEN <<<"$1"' _ "$envn"
  fi
done
# The two pre-14 steps that gain lines: otherwise byte-equal to main's (blank lines and step-level comments ignored).
r39_main_step() {
  local j n
  for j in "${!FIX_DSTEPS[@]}"; do
    n="$(grep -E '^      (- )?name:' <<<"${FIX_DSTEPS[$j]}" | head -n 1 | sed -E 's/^      (- )?name:[[:space:]]*//')"
    [ "$n" = "$1" ] && { printf '%s' "${FIX_DSTEPS[$j]}"; return; }
  done
}
if [ "$i_db" -ge 0 ]; then
  got="$(grep -Exv '        env:[[:space:]]*|          (SUPABASE_ACCESS_TOKEN|SUPABASE_DB_PASSWORD|PIN_LOGIN_FORWARD_SECRET): \$\{\{ secrets\.(SUPABASE_ACCESS_TOKEN|SUPABASE_DB_PASSWORD|PIN_LOGIN_FORWARD_SECRET) \}\}' <<<"${STEPS[$i_db]}")"
  check 'R39: "Database migrations + Edge Functions" minus its new env block equals main'"'"'s step' \
    test "$(norm "$got")" = "$(norm "$(r39_main_step 'Database migrations + Edge Functions')")"
fi
if [ "$i_webs" -ge 0 ]; then
  got="$(grep -Fxv -e '          PIN_LOGIN_FORWARD_SECRET: ${{ secrets.PIN_LOGIN_FORWARD_SECRET }}' \
                  -e '          NEXT_PUBLIC_WP_WEB_APP_URL: ${{ vars.WEB_APP_ORIGIN }}' \
                  -e '          [ "${PIPESTATUS[0]}" -eq 0 ] || { echo "::error::Web deploy: vercel deploy failed"; exit 1; }' \
                  -e '          [ -n "$url" ] || { echo "::error::Web deploy: no deployment URL captured"; exit 1; }' <<<"${STEPS[$i_webs]}")"
  # Approved aligned edit (maint 14-deploy-hardening C2, architect ruling 25 Dec): the two ruled fail-closed lines are
  # excluded too (case 22 pins them); every other line of the step stays byte-equal to main's.
  check 'R39: "Web (Vercel)" minus the R39 line, the S13 NEXT_PUBLIC_WP_WEB_APP_URL line and the two C2 fail-closed lines equals main'"'"'s step' \
    test "$(norm "$got")" = "$(norm "$(r39_main_step 'Web (Vercel)')")"
fi

# 19. Fix-forward from S21 (deploy run 51533645684): "Web app (Vercel, prebuilt)" fails closed. Actions runs the step
#     with `bash -e` and no pipefail, so `vercel deploy … | tee` swallowed `Error: Project not found` and the step went
#     green with an empty URL. Pinned here: (a) the run script sets pipefail (`set -o pipefail`, `set -eo pipefail`, …)
#     on a line before the `vercel deploy` pipe, or checks PIPESTATUS[0] after it (same rule as regression-wiring.test.sh
#     l.602); (b) when no `https://….vercel.app` URL was captured it exits 1 with one fixed `::error::` line (identical
#     for every target and every cause), printing no value, and writes no empty "Web app deployed" summary line.
#     Behaviour runs the step's run script with stubs (as case 11): deploy fails with output and no URL → non-zero;
#     deploy exits 0 with no URL → exit 1 + the fixed ::error::; deploy prints a URL → exit 0 and the URL in the summary.
#     The console step "Web (Vercel)" has the same latent pipe; not pinned here (follow-up, not in 14's rulings).
echo "# 19. deploy.yml web-app deploy fails closed (pipefail; no URL → exit 1 with a fixed ::error::)"
mapfile -d $'\036' -t STEPS < <(all_steps <<<"$DJ")
i_f19=$(named_step 'Web app (Vercel, prebuilt)')
if [ "$i_f19" -lt 0 ]; then
  bad "deploy.yml: step \"Web app (Vercel, prebuilt)\" found once (index $i_f19)"
else
  F19_RUN="$(run_of "${STEPS[$i_f19]}")"
  check 'web-app step: pipefail set before the vercel deploy pipe, or PIPESTATUS[0] checked after it' bash -c '
    run="$(grep -Ev "^[[:space:]]*#" <<<"$1")"
    d="$(grep -nE "vercel@[^ ]+[[:space:]]+deploy[[:space:]].*\|" <<<"$run" | head -n 1 | cut -d: -f1)"
    [ -n "$d" ] || exit 1
    p="$(grep -nE "(^|[;&[:space:]])set[[:space:]]+(-[a-z]*o[[:space:]]+pipefail|-o[[:space:]]+pipefail)" <<<"$run" | head -n 1 | cut -d: -f1)"
    { [ -n "$p" ] && [ "$p" -lt "$d" ]; } || tail -n "+$d" <<<"$run" | grep -Fq "PIPESTATUS[0]"' _ "$F19_RUN"
  check 'web-app step: the run script holds an `exit 1` and an `::error::` line' \
    bash -c 'grep -Eq "(^|[;&[:space:]])exit[[:space:]]+1([[:space:];]|$)" <<<"$1" && grep -Fq "::error::" <<<"$1"' _ "$F19_RUN"
  T19="$(mktemp -d)"; mkdir -p "$T19/bin" "$T19/work"
  # MODE: fail = deploy prints the S21 error and exits 1; nourl = deploy prints the error and exits 0; ok = prints a URL.
  for b in pnpm npx curl; do
    cat > "$T19/bin/$b" <<STUB
#!/usr/bin/env bash
printf '%s\n' "$b \$*" >> "$T19/calls.log"
if [ "$b" = npx ]; then
  case "\$*" in
    *" deploy "*|*" deploy")
      case "\$F19_MODE" in
        ok) echo "https://wellnesspass-app-planted-x1.vercel.app"; exit 0 ;;
        nourl) echo 'Error: Project not found ({"VERCEL_PROJECT_ID":"prj_planted19","VERCEL_ORG_ID":"team_planted19"})' >&2; exit 0 ;;
        fail) echo 'Error: Project not found ({"VERCEL_PROJECT_ID":"prj_planted19","VERCEL_ORG_ID":"team_planted19"})' >&2; exit 1 ;;
      esac ;;
  esac
fi
[ "$b" = curl ] && echo '{"id":"dpl_planted"}'
if [ "$b" = pnpm ] && [ "\$1" = build:web-app ]; then mkdir -p .vercel/output/static && echo '<!doctype html>' > .vercel/output/static/index.html && echo '{"version":3}' > .vercel/output/config.json; fi
exit 0
STUB
    chmod +x "$T19/bin/$b"
  done
  f19_run() { # target, mode → sets rc19, out19, sum19
    : > "$T19/calls.log"; : > "$T19/summary.md"; rm -rf "$T19/work/.vercel"
    out19="$(cd "$T19/work" && env -i PATH="$T19/bin:$PATH" HOME="$T19" F19_MODE="$2" TARGET="$1" VERCEL_TOKEN=tok_planted19 \
      VERCEL_ORG_ID=team_planted19 VERCEL_PROJECT_ID=prj_planted19 EXPO_PUBLIC_SUPABASE_URL=https://abcdefghijklmnopqrst.supabase.co \
      EXPO_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_planted19 EXPO_PUBLIC_SENTRY_DSN= EXPO_PUBLIC_WP_ENV="$1" \
      GITHUB_STEP_SUMMARY="$T19/summary.md" GITHUB_SHA=0000000 GITHUB_WORKSPACE="$T19/work" \
      bash --noprofile --norc -e -c "$F19_RUN" 2>&1)"
    rc19=$?
    sum19="$(cat "$T19/summary.md")"
  }
  errs=""
  for tgt in dev staging prod; do
    f19_run "$tgt" fail
    check "web-app step ($tgt, vercel deploy exits 1 behind the tee): the step fails (rc $rc19)" test "$rc19" -ne 0
    check "web-app step ($tgt, vercel deploy exits 1): no \"Web app deployed\" summary line" \
      bash -c '! grep -Fq "Web app deployed" <<<"$1"' _ "$sum19"
    f19_run "$tgt" nourl
    check "web-app step ($tgt, deploy exits 0 with no URL): exits 1 (rc $rc19)" test "$rc19" = 1
    e="$(grep -E '^::error::' <<<"$out19" || true)"
    check "web-app step ($tgt, no URL): exactly one ::error:: line" test "$(grep -c . <<<"$e")" = 1 -a -n "$e"
    check "web-app step ($tgt, no URL): the ::error:: line prints no value (token, org, project, anon key, Vercel output)" \
      bash -c '[ -n "$1" ] && ! grep -Eq "planted|Project not found|VERCEL_|https?://" <<<"$1"' _ "$e"
    check "web-app step ($tgt, no URL): no \"Web app deployed\" summary line" \
      bash -c '! grep -Fq "Web app deployed" <<<"$1"' _ "$sum19"
    check "web-app step ($tgt, no URL): no planted value in the step summary" bash -c '! grep -q planted <<<"$1"' _ "$sum19"
    errs+="$e"$'\n'
    f19_run "$tgt" ok
    check "web-app step ($tgt, URL printed): exits 0 (rc $rc19)" test "$rc19" = 0
    check "web-app step ($tgt, URL printed): the summary names the deployed URL" \
      grep -Fq 'https://wellnesspass-app-planted-x1.vercel.app' <<<"$sum19"
  done
  check 'web-app step: the ::error:: line is fixed (identical for dev, staging and prod)' \
    test "$(grep -v '^$' <<<"$errs" | sort -u | grep -c .)" = 1
  rm -rf "$T19"
fi

# 20. Fix-forward from 14-B B8 (dev regression dispatch 51651099603 on main 264e9ec): on dev/staging the web-app deploy
#     is a preview deployment, and nothing pointed the fixed host (vars.WEB_APP_ORIGIN) at it, so the hosted web-app
#     tests ran against an earlier build. The console step "Web (Vercel)" aliases through the Vercel REST API; the web
#     app now does the same. Pinned: (a) the step env holds exactly one line `WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }}`
#     (case 18 pins the set); (b) dev/staging with an origin: after the captured URL, one GET
#     api.vercel.com/v13/deployments/<deployment host>?teamId=$VERCEL_ORG_ID and one POST
#     api.vercel.com/v2/deployments/<id>/aliases?teamId=$VERCEL_ORG_ID, both with the bearer token, whose alias is
#     exactly the origin's host (no scheme, no slash); exit 0 and a summary line naming the origin; (c) lookup failure,
#     lookup without an id, or alias failure → exit 1 with one fixed `::error::` line (identical for every cause and
#     target), printing no token, team, project or deployment id and no API body, and no alias summary line; (d) prod
#     (`--prod` moves the production domain) and an empty origin (step 0 refuses that on hosted targets; cases 11/19 run
#     without it) make no Vercel API call. Stubs as cases 11/19; nothing reaches Vercel.
echo "# 20. deploy.yml web-app deploy points the fixed host (WEB_APP_ORIGIN) at the new deployment on dev/staging"
mapfile -d $'\036' -t STEPS < <(all_steps <<<"$DJ")
i_f20=$(named_step 'Web app (Vercel, prebuilt)')
if [ "$i_f20" -lt 0 ]; then
  bad "deploy.yml: step \"Web app (Vercel, prebuilt)\" found once (index $i_f20)"
else
  F20_STEP="${STEPS[$i_f20]}"
  F20_RUN="$(run_of "$F20_STEP")"
  check 'web-app step env: exactly one line `WEB_APP_ORIGIN: ${{ vars.WEB_APP_ORIGIN }}` and no other WEB_APP_ORIGIN mapping' \
    bash -c '[ "$(grep -Fxc "          WEB_APP_ORIGIN: \${{ vars.WEB_APP_ORIGIN }}" <<<"$1")" = 1 ] &&
      [ "$(grep -Ec "^[[:space:]]+WEB_APP_ORIGIN:" <<<"$1")" = 1 ]' _ "$F20_STEP"
  check 'web-app step run: never echoes/printfs $VERCEL_TOKEN, $VERCEL_ORG_ID or $VERCEL_PROJECT_ID' \
    bash -c '! grep -E "(echo|printf)" <<<"$1" | grep -Eq "\\\$\{?VERCEL_(TOKEN|ORG_ID|PROJECT_ID)"' _ "$F20_RUN"
  T20="$(mktemp -d)"; mkdir -p "$T20/bin" "$T20/work"
  # F20_MODE: ok | lookup_fail (v13 HTTP error) | lookup_noid (v13 200 without id) | alias_fail (alias POST HTTP error)
  for b in pnpm npx curl; do
    cat > "$T20/bin/$b" <<STUB
#!/usr/bin/env bash
printf '%s\n' "$b \$*" >> "$T20/calls.log"
if [ "$b" = npx ]; then
  case "\$*" in *" deploy "*|*" deploy") echo "https://wellnesspass-app-planted-x1.vercel.app"; exit 0 ;; esac
fi
if [ "$b" = curl ]; then
  case "\$*" in
    *api.vercel.com/v13/deployments/*)
      case "\$F20_MODE" in
        lookup_fail) echo 'curl: (22) The requested URL returned error: 403' >&2; exit 22 ;;
        lookup_noid) echo '{"error":{"code":"not_found","message":"planted20 body"}}'; exit 0 ;;
        *) echo '{"id":"dpl_planted20","url":"wellnesspass-app-planted-x1.vercel.app","readyState":"READY"}'; exit 0 ;;
      esac ;;
    *api.vercel.com/v2/deployments/*/aliases*)
      case "\$F20_MODE" in
        alias_fail) echo 'curl: (22) The requested URL returned error: 409' >&2; exit 22 ;;
        *) echo '{"uid":"als_planted20","alias":"planted20-alias","created":"2026-12-25T00:00:00.000Z"}'; exit 0 ;;
      esac ;;
  esac
  echo '{"id":"dpl_planted20"}'
fi
if [ "$b" = pnpm ] && [ "\$1" = build:web-app ]; then mkdir -p .vercel/output/static && echo '<!doctype html>' > .vercel/output/static/index.html && echo '{"version":3}' > .vercel/output/config.json; fi
exit 0
STUB
    chmod +x "$T20/bin/$b"
  done
  F20_ORIGIN='https://wellnesspass-app-planted20.vercel.app'
  F20_HOST='wellnesspass-app-planted20.vercel.app'
  f20_run() { # target, mode, origin → sets rc20, out20, sum20, calls20
    : > "$T20/calls.log"; : > "$T20/summary.md"; rm -rf "$T20/work/.vercel"
    out20="$(cd "$T20/work" && env -i PATH="$T20/bin:$PATH" HOME="$T20" F20_MODE="$2" TARGET="$1" WEB_APP_ORIGIN="$3" \
      VERCEL_TOKEN=tok_planted20 VERCEL_ORG_ID=team_planted20 VERCEL_PROJECT_ID=prj_planted20 \
      EXPO_PUBLIC_SUPABASE_URL=https://abcdefghijklmnopqrst.supabase.co EXPO_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_planted20 \
      EXPO_PUBLIC_SENTRY_DSN= EXPO_PUBLIC_WP_ENV="$1" GITHUB_STEP_SUMMARY="$T20/summary.md" GITHUB_SHA=0000000 \
      GITHUB_WORKSPACE="$T20/work" bash --noprofile --norc -e -c "$F20_RUN" 2>&1)"
    rc20=$?
    sum20="$(cat "$T20/summary.md")"
    calls20="$(cat "$T20/calls.log")"
  }
  NOVAL_RE='tok_planted20|team_planted20|prj_planted20|dpl_planted20|als_planted20|planted20 body'
  errs20=""
  for tgt in dev staging; do
    f20_run "$tgt" ok "$F20_ORIGIN"
    check "web-app step ($tgt, origin set): exits 0 (rc $rc20)" test "$rc20" = 0
    look="$(grep -E '^curl .*api\.vercel\.com/v13/deployments/' <<<"$calls20" || true)"
    alias="$(grep -E '^curl .*api\.vercel\.com/v2/deployments/[^ /?]+/aliases' <<<"$calls20" || true)"
    check "web-app step ($tgt): exactly one v13 deployment lookup, for the captured deployment host, scoped to the team" \
      bash -c '[ "$(grep -c . <<<"$1")" = 1 ] &&
        grep -Fq "https://api.vercel.com/v13/deployments/wellnesspass-app-planted-x1.vercel.app?teamId=team_planted20" <<<"$1"' _ "$look"
    check "web-app step ($tgt): exactly one alias POST, to the looked-up deployment id, scoped to the team" \
      bash -c '[ "$(grep -c . <<<"$1")" = 1 ] &&
        grep -Fq "https://api.vercel.com/v2/deployments/dpl_planted20/aliases?teamId=team_planted20" <<<"$1" &&
        grep -Eq "(^| )-X[[:space:]]*POST( |$)|(^| )--request[[:space:]]+POST( |$)" <<<"$1"' _ "$alias"
    check "web-app step ($tgt): both API calls carry the bearer token" \
      bash -c 'grep -Fq "Authorization: Bearer tok_planted20" <<<"$1" && grep -Fq "Authorization: Bearer tok_planted20" <<<"$2"' _ "$look" "$alias"
    check "web-app step ($tgt): the alias is exactly the host of WEB_APP_ORIGIN ($F20_HOST; no scheme, no slash)" \
      bash -c 'grep -Eq "\"alias\"[[:space:]]*:[[:space:]]*\"wellnesspass-app-planted20\.vercel\.app\"" <<<"$1" &&
        [ "$(grep -Eo "\"alias\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" <<<"$1" | sort -u | grep -c .)" = 1 ]' _ "$alias"
    check "web-app step ($tgt): order = vercel deploy, then the lookup, then the alias POST" bash -c '
      d="$(grep -nE "^npx .*vercel@[^ ]+ deploy" <<<"$1" | head -n 1 | cut -d: -f1)"
      l="$(grep -nE "^curl .*api\.vercel\.com/v13/deployments/" <<<"$1" | head -n 1 | cut -d: -f1)"
      a="$(grep -nE "^curl .*/aliases" <<<"$1" | head -n 1 | cut -d: -f1)"
      [ -n "$d" ] && [ -n "$l" ] && [ -n "$a" ] && [ "$d" -lt "$l" ] && [ "$l" -lt "$a" ]' _ "$calls20"
    check "web-app step ($tgt): the summary names the fixed origin" grep -Fq "$F20_ORIGIN" <<<"$sum20"
    check "web-app step ($tgt, ok): no ::error:: line" bash -c '! grep -q "::error::" <<<"$1"' _ "$out20"
    check "web-app step ($tgt, ok): no token, team, project or deployment id in the output or the summary" \
      bash -c '! grep -Eq "$1" <<<"$2$3"' _ "$NOVAL_RE" "$out20" "$sum20"
    for mode in lookup_fail lookup_noid alias_fail; do
      f20_run "$tgt" "$mode" "$F20_ORIGIN"
      check "web-app step ($tgt, $mode): exits 1 (rc $rc20)" test "$rc20" = 1
      e="$(grep -E '^::error::' <<<"$out20" || true)"
      check "web-app step ($tgt, $mode): exactly one ::error:: line" test -n "$e" -a "$(grep -c . <<<"$e")" = 1
      check "web-app step ($tgt, $mode): the ::error:: line prints no value (ids, token, URL, host, API body)" \
        bash -c '[ -n "$1" ] && ! grep -Eq "planted|VERCEL_|https?://|vercel\.app|dpl_|tok_|team_|prj_" <<<"$1"' _ "$e"
      check "web-app step ($tgt, $mode): no token, team, project or deployment id or API body in the output or the summary" \
        bash -c '! grep -Eq "$1" <<<"$2$3"' _ "$NOVAL_RE" "$out20" "$sum20"
      check "web-app step ($tgt, $mode): no summary line naming the fixed origin" bash -c '! grep -Fq "$1" <<<"$2"' _ "$F20_HOST" "$sum20"
      errs20+="$e"$'\n'
    done
    f20_run "$tgt" ok ''
    check "web-app step ($tgt, origin empty): exits 0 and makes no Vercel API call (step 0 refuses an empty origin)" \
      bash -c '[ "$1" = 0 ] && ! grep -q "api\.vercel\.com" <<<"$2"' _ "$rc20" "$calls20"
  done
  check 'web-app step: the alias ::error:: line is fixed (identical for every cause and for dev and staging)' \
    test "$(grep -v '^$' <<<"$errs20" | sort -u | grep -c .)" = 1
  f20_run prod ok "$F20_ORIGIN"
  check "web-app step (prod, origin set): exits 0 (rc $rc20) and makes no Vercel API call (--prod moves the domain)" \
    bash -c '[ "$1" = 0 ] && ! grep -q "api\.vercel\.com" <<<"$2"' _ "$rc20" "$calls20"
  rm -rf "$T20"
fi

# 21. maint 14-deploy-hardening C1 (architect ruling 25 Dec, owner default): step 0 validates the project id format.
echo "# 21. deploy.yml step 0: VERCEL_WEB_APP_PROJECT_ID must match ^prj_[A-Za-z0-9]+\$ (fixed ::error::, no value)"
mapfile -d $'\036' -t STEPS < <(all_steps <<<"$DJ")
i_f21=$(only_step 'web-app config missing for')
if [ "$i_f21" -lt 0 ]; then
  bad "deploy.yml: step 0 not found once (index $i_f21)"
else
  F21_RUN="$(run_of "${STEPS[$i_f21]}")"
  T21="$(mktemp -d)"
  f21_run() { # target, project id → sets rc21, out21 (stdout + stderr + summary/output/env files)
    : > "$T21/summary.md"
    local byp='bypass_planted21'; [ "$1" = prod ] && byp=''
    out21="$(cd "$T21" && env -i PATH="$PATH" HOME="$T21" TARGET="$1" WEB_APP_ORIGIN="https://wellnesspass-app-$1.vercel.app" \
      VERCEL_WEB_APP_PROJECT_ID="$2" VERCEL_WEB_APP_BYPASS="$byp" GITHUB_STEP_SUMMARY="$T21/summary.md" \
      GITHUB_OUTPUT="$T21/out" GITHUB_ENV="$T21/env" bash --noprofile --norc -e -c "$F21_RUN" 2>&1)"
    rc21=$?
    out21="$out21$(cat "$T21/summary.md" "$T21/out" "$T21/env" 2>/dev/null)"
  }
  # The ruling's malformed shapes; ids that can carry one hold the marker `planted21` so a printed value is caught.
  F21_BAD=('prj_' 'prj-planted21' 'PRJ_planted21' 'planted21' ' prj_planted21' 'prj_planted21_1' $'prj_planted21\n')
  errs21=""
  for tgt in dev staging prod; do
    want="::error::web-app config invalid for $tgt: VERCEL_WEB_APP_PROJECT_ID (expected prj_ + letters/digits)"
    for id in "${F21_BAD[@]}"; do
      shown="$(printf '%q' "$id")"
      f21_run "$tgt" "$id"
      check "step 0 ($tgt, VERCEL_WEB_APP_PROJECT_ID=$shown): exits non-zero (rc $rc21)" test "$rc21" != 0
      check "step 0 ($tgt, VERCEL_WEB_APP_PROJECT_ID=$shown): prints exactly the fixed line \"$want\"" \
        bash -c '[ "$(grep -Fxc -- "$1" <<<"$2")" = 1 ]' _ "$want" "$out21"
      check "step 0 ($tgt, VERCEL_WEB_APP_PROJECT_ID=$shown): no value printed, no \"present\" line" \
        bash -c '! grep -Eq "planted|web-app config present" <<<"$1"' _ "$out21"
      errs21+="$(grep -E '^::error::' <<<"$out21" || true)"$'\n'
    done
    f21_run "$tgt" 'prj_planted21AbC9'
    check "step 0 ($tgt, valid id prj_ + letters/digits): exits 0 (rc $rc21), no ::error::, no value printed" \
      bash -c '[ "$1" = 0 ] && ! grep -Eq "::error::|planted" <<<"$2"' _ "$rc21" "$out21"
    f21_run "$tgt" ''
    check "step 0 ($tgt, id empty): still \"missing\" (empty check first), never \"invalid\"" \
      bash -c '[ "$1" != 0 ] && grep -Fq "web-app config missing for $3: VERCEL_WEB_APP_PROJECT_ID" <<<"$2" &&
        ! grep -Fq "web-app config invalid" <<<"$2"' _ "$rc21" "$out21" "$tgt"
  done
  check 'step 0: the invalid-id ::error:: line is the same for every malformed shape (one per target, 3 in all)' \
    test "$(grep -v '^$' <<<"$errs21" | sort -u | grep -c .)" = 3
  rm -rf "$T21"
fi

# 22. maint 14-deploy-hardening C2 (architect ruling 25 Dec, owner default): the console step "Web (Vercel)" fails closed.
echo "# 22. deploy.yml console step \"Web (Vercel)\" fails closed (vercel deploy exit status; no URL → fixed ::error::)"
mapfile -d $'\036' -t STEPS < <(all_steps <<<"$DJ")
i_f22=$(named_step 'Web (Vercel)')
F22_PIPE_LINE='[ "${PIPESTATUS[0]}" -eq 0 ] || { echo "::error::Web deploy: vercel deploy failed"; exit 1; }'
F22_URL_LINE='[ -n "$url" ] || { echo "::error::Web deploy: no deployment URL captured"; exit 1; }'
F22_ERR_DEPLOY='::error::Web deploy: vercel deploy failed'
F22_ERR_NOURL='::error::Web deploy: no deployment URL captured'
if [ "$i_f22" -lt 0 ]; then
  bad "deploy.yml: step \"Web (Vercel)\" found once (index $i_f22)"
else
  F22_RUN="$(run_of "${STEPS[$i_f22]}")"
  # Next non-blank, non-comment line after the first line matching ERE $2 (run script $1).
  f22_next_after() { grep -Ev '^[[:space:]]*(#|$)' <<<"$1" | grep -EA1 -- "$2" | sed -n 2p; }
  check 'console step: the line right after `vercel deploy … | tee /tmp/vercel.txt` is exactly the ruled PIPESTATUS[0] check' \
    test "$(f22_next_after "$F22_RUN" 'vercel@[^ ]+[[:space:]]+deploy[[:space:]].*\|[[:space:]]*tee[[:space:]]+/tmp/vercel\.txt')" = "$F22_PIPE_LINE"
  check 'console step: the line right after `url=$(grep … /tmp/vercel.txt …)` is exactly the ruled empty-URL check' \
    test "$(f22_next_after "$F22_RUN" '^url=\$\(grep .*/tmp/vercel\.txt')" = "$F22_URL_LINE"
  check 'console step: each ruled line appears exactly once; no pipefail (ruling)' bash -c '
    [ "$(grep -Fxc -- "$2" <<<"$1")" = 1 ] && [ "$(grep -Fxc -- "$3" <<<"$1")" = 1 ] && ! grep -q pipefail <<<"$1"' _ "$F22_RUN" "$F22_PIPE_LINE" "$F22_URL_LINE"
  T22="$(mktemp -d)"; mkdir -p "$T22/bin" "$T22/work"
  # F22_MODE: ok = deploy prints a URL, exits 0; failurl = prints a URL, exits 1; fail = prints an error, exits 1;
  # nourl = prints an error, exits 0. pull/build exit 0; curl answers the project PATCH, the v13 lookup and the alias POST.
  for b in npx curl; do
    cat > "$T22/bin/$b" <<STUB
#!/usr/bin/env bash
printf '%s\n' "$b \$*" >> "$T22/calls.log"
if [ "$b" = npx ]; then
  case "\$*" in
    *" deploy "*|*" deploy")
      case "\$F22_MODE" in
        ok) echo "https://wellnesspass-planted-x22.vercel.app"; exit 0 ;;
        failurl) echo "https://wellnesspass-planted-x22.vercel.app"; echo 'Error: deployment planted22 failed' >&2; exit 1 ;;
        fail) echo 'Error: Project not found ({"VERCEL_PROJECT_ID":"prj_planted22","VERCEL_ORG_ID":"team_planted22"})' >&2; exit 1 ;;
        nourl) echo 'Error: Project not found ({"VERCEL_PROJECT_ID":"prj_planted22","VERCEL_ORG_ID":"team_planted22"})' >&2; exit 0 ;;
      esac ;;
  esac
fi
[ "$b" = curl ] && echo '{"id":"dpl_planted22"}'
exit 0
STUB
    chmod +x "$T22/bin/$b"
  done
  f22_run() { # target, mode → sets rc22, out22, sum22, calls22
    : > "$T22/calls.log"; : > "$T22/summary.md"; rm -rf "$T22/work/.vercel"
    out22="$(cd "$T22/work" && env -i PATH="$T22/bin:$PATH" HOME="$T22" F22_MODE="$2" TARGET="$1" VERCEL_TOKEN=tok_planted22 \
      VERCEL_ORG_ID=team_planted22 VERCEL_PROJECT_ID=prj_planted22 WEB_ALIAS=wellnesspass-alias-planted22.vercel.app \
      PIN_LOGIN_FORWARD_SECRET= NEXT_PUBLIC_SUPABASE_URL=https://abcdefghijklmnopqrst.supabase.co \
      NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_planted22 NEXT_PUBLIC_WP_ENV="$1" GITHUB_STEP_SUMMARY="$T22/summary.md" \
      GITHUB_SHA=0000000 GITHUB_WORKSPACE="$T22/work" bash --noprofile --norc -e -c "$F22_RUN" 2>&1)"
    rc22=$?
    sum22="$(cat "$T22/summary.md")"
    calls22="$(cat "$T22/calls.log")"
  }
  F22_ALIAS_RE='api\.vercel\.com/(v13/deployments/|v2/deployments/[^ ]*/aliases)'
  errs22=""
  for tgt in dev staging prod; do
    for mode in fail failurl; do
      f22_run "$tgt" "$mode"
      check "console step ($tgt, $mode: vercel deploy exits 1 behind the tee): the step fails (rc $rc22)" test "$rc22" -ne 0
      e="$(grep -E '^::error::' <<<"$out22" || true)"
      check "console step ($tgt, $mode): exactly one ::error:: line, \"$F22_ERR_DEPLOY\"" test "$e" = "$F22_ERR_DEPLOY"
      check "console step ($tgt, $mode): no \"Deployed \" summary line" bash -c '! grep -Fq "Deployed " <<<"$1"' _ "$sum22"
      check "console step ($tgt, $mode): no alias API call (v13 lookup or alias POST)" bash -c '! grep -Eq "$1" <<<"$2"' _ "$F22_ALIAS_RE" "$calls22"
      check "console step ($tgt, $mode): no planted value in the step summary" bash -c '! grep -q planted <<<"$1"' _ "$sum22"
      errs22+="$e"$'\n'
    done
    f22_run "$tgt" nourl
    check "console step ($tgt, deploy exits 0 with no URL): exits 1 (rc $rc22)" test "$rc22" = 1
    e="$(grep -E '^::error::' <<<"$out22" || true)"
    check "console step ($tgt, no URL): exactly one ::error:: line, \"$F22_ERR_NOURL\"" test "$e" = "$F22_ERR_NOURL"
    check "console step ($tgt, no URL): the ::error:: line prints no value" \
      bash -c '[ -n "$1" ] && ! grep -Eq "planted|Project not found|VERCEL_|https?://" <<<"$1"' _ "$e"
    check "console step ($tgt, no URL): no \"Deployed \" summary line" bash -c '! grep -Fq "Deployed " <<<"$1"' _ "$sum22"
    check "console step ($tgt, no URL): no alias API call (v13 lookup or alias POST)" bash -c '! grep -Eq "$1" <<<"$2"' _ "$F22_ALIAS_RE" "$calls22"
    check "console step ($tgt, no URL): no planted value in the step summary" bash -c '! grep -q planted <<<"$1"' _ "$sum22"
    errs22+="$e"$'\n'
    f22_run "$tgt" ok
    check "console step ($tgt, URL printed): exits 0 (rc $rc22), no ::error::" \
      bash -c '[ "$1" = 0 ] && ! grep -q "::error::" <<<"$2"' _ "$rc22" "$out22"
    check "console step ($tgt, URL printed): the summary holds \"Deployed https://wellnesspass-planted-x22.vercel.app\"" \
      grep -Fxq 'Deployed https://wellnesspass-planted-x22.vercel.app' <<<"$sum22"
  done
  check 'console step: the ::error:: lines are fixed (two in all over every target and cause: deploy failed, no URL)' \
    test "$(grep -v '^$' <<<"$errs22" | sort -u | tr '\n' '|')" = "$F22_ERR_NOURL|$F22_ERR_DEPLOY|"  # sort -u order (n < v)
  rm -rf "$T22"
fi

if [ "$fail" -ne 0 ]; then echo "web-app-wiring: FAILURES"; exit 1; fi
echo "web-app-wiring: all checks passed"
