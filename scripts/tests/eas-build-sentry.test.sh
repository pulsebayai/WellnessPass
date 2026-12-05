#!/usr/bin/env bash
# fix/eas-apk-sentry (owner 5 Dec, "Upload maps, fail-soft"): static check of the Sentry wiring of the step
# "Installable APK (EAS Build)" in .github/workflows/deploy.yml. The only Android EAS build (30 Nov, d09a6ad) died in
# :app:createBundleReleaseJsAndAssets_SentryUpload_… because the EAS build environment had no Sentry org/project/token.
# The `eas build` runs on EAS servers, so these must reach the EAS environment (eas env:create / env:set), not just the
# GitHub step env. Plain grep/awk (no YAML library in the repo); continuation lines (`\`) are joined first. Asserts:
#   1. SENTRY_ORG (value ${{ vars.SENTRY_ORG }}) and SENTRY_PROJECT (value wp-mobile) are created in the EAS env.
#   2. SENTRY_AUTH_TOKEN is created with --visibility secret or sensitive (eas-cli 27.11.0 accepts
#      plaintext|sensitive|secret; either non-plaintext value is accepted here), never plaintext, from
#      secrets.SENTRY_AUTH_TOKEN (inline, or via the step env as "$SENTRY_AUTH_TOKEN").
#   3. SENTRY_ALLOW_FAILURE is created in the EAS env with value true (and no other value).
#   4. The token is never echoed/printed/tee'd/written to $GITHUB_*, never on a plaintext line or in a `for … in`
#      list, the step has no `set -x`, the token line has no --json, and the token is not at workflow or job level env.
#   5. Every SENTRY_* creation targets "$ENVNAME", is --non-interactive and overwrites on re-run (env:set, or
#      env:create --force); the three EXPO_PUBLIC_* creations and the `eas build … --no-wait` line are still present,
#      and every env creation comes before `eas build`.
# Never reads or prints a secret value (the workflow holds only `${{ secrets.* }}` expressions).
set -uo pipefail
export LC_ALL=C
WF="$(cd "$(dirname "$0")/../.." && pwd)/.github/workflows/deploy.yml"
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }
check() { # label, command…
  local label="$1"; shift
  if "$@"; then ok "$label"; else bad "$label"; fi
}

[ -f "$WF" ] || { echo "FAIL deploy.yml not found"; echo "eas-build-sentry: FAILURES"; exit 1; }

# The step block (from its `      - ` line to the next step or a less-indented line), continuation lines joined.
STEP_NAME_RE='^      - name:[[:space:]]*Installable APK \(EAS Build\)[[:space:]]*$'
step="$(PAT="$STEP_NAME_RE" awk '
  BEGIN { pat = ENVIRON["PAT"] }
  /^      - / { inb = ($0 ~ pat); if (inb) n++ }
  inb && !/^      - / && (/^[^ ]/ || /^ {0,5}[^ ]/) { inb = 0 }
  inb { print }
  END { if (n != 1) exit 1 }
' "$WF" | awk '{ if (sub(/\\[[:space:]]*$/, " ")) { buf = buf $0 } else { print buf $0; buf = "" } } END { if (buf != "") print buf }')"
step_count="$(grep -Ec "$STEP_NAME_RE" "$WF" || true)"

# One record per EAS env variable creation in the step: NAME<TAB>VALUE<TAB>VISIBILITY<TAB>LINE_NO<TAB>FLAGS.
# Direct form: `eas-cli@… env:create|env:set … --name NAME --value V --visibility X`.
# Loop form: `for kv in "NAME=V" …; do` followed by an env:create|env:set line using --name "${kv%%=*}".
# FLAGS: f = --force, s = env:set, n = --non-interactive, e = --environment "$ENVNAME", j = --json.
records="$(awk '
  function strip(v) { gsub(/^["\x27]|["\x27]$/, "", v); return v }
  function opt(line, flag,   s) {
    if (match(line, "--" flag "[ =](\"[^\"]*\"|\x27[^\x27]*\x27|[^ ]+)")) {
      s = substr(line, RSTART + length(flag) + 3, RLENGTH - length(flag) - 3); return strip(s)
    }
    return ""
  }
  function flags(line,   f) {
    f = ""
    if (line ~ /--force([ ]|$)/) f = f "f"
    if (line ~ /env:set([ ]|$)/) f = f "s"
    if (line ~ /--non-interactive([ ]|$)/) f = f "n"
    if (line ~ /--environment[ =]"?\$\{?ENVNAME\}?"?([ ]|$)/) f = f "e"
    if (line ~ /--json([ ]|$)/) f = f "j"
    return f
  }
  /(^|[ ;])for [A-Za-z_]+ in / {
    np = 0; rest = $0
    while (match(rest, /"[A-Za-z_][A-Za-z0-9_]*=[^"]*"/)) {
      kv = substr(rest, RSTART + 1, RLENGTH - 2); rest = substr(rest, RSTART + RLENGTH)
      np++; pn[np] = substr(kv, 1, index(kv, "=") - 1); pv[np] = substr(kv, index(kv, "=") + 1)
    }
    next
  }
  /eas-cli@[^ ]+ env:(create|set)([ ]|$)/ {
    name = opt($0, "name"); vis = opt($0, "visibility"); fl = flags($0)
    if (name ~ /^\$\{?[A-Za-z_]+%%=/ && np > 0) {
      for (i = 1; i <= np; i++) printf "%s\t%s\t%s\t%d\t%s\n", pn[i], pv[i], vis, NR, fl
      np = 0
    } else if (name != "") {
      printf "%s\t%s\t%s\t%d\t%s\n", name, opt($0, "value"), vis, NR, fl
    }
  }
' <<<"$step")"

rec_of() { awk -F'\t' -v n="$1" '$1 == n' <<<"$records"; }
build_line_no="$(grep -nE 'eas-cli@27\.11\.0[[:space:]]+build[[:space:]]' <<<"$step" | head -1 | cut -d: -f1)"
step_maps() { # NAME, ERE for the expression: the step env maps NAME to it
  grep -Eq "^[[:space:]]+$1:[[:space:]]*\\\$\\{\\{[[:space:]]*$2[[:space:]]*\\}\\}[[:space:]]*$" <<<"$step"
}

echo "# 0. the step"
check 'exactly one step named "Installable APK (EAS Build)"' test "$step_count" = 1

echo "# 1. SENTRY_ORG and SENTRY_PROJECT are created in the EAS env"
check 'SENTRY_ORG is created in the EAS env with value ${{ vars.SENTRY_ORG }} (inline or via step env)' bash -c '
  r="$(awk -F"\t" "\$1==\"SENTRY_ORG\"" <<<"$1")"; [ -n "$r" ] || exit 1
  v="$(cut -f2 <<<"$r" | head -1)"
  grep -Eq "^\\\$\\{\\{[[:space:]]*vars\.SENTRY_ORG[[:space:]]*\\}\\}$" <<<"$v" && exit 0
  grep -Eq "^\\\$\\{?SENTRY_ORG\\}?$" <<<"$v" && grep -Eq "^[[:space:]]+SENTRY_ORG:[[:space:]]*\\\$\\{\\{[[:space:]]*vars\.SENTRY_ORG[[:space:]]*\\}\\}[[:space:]]*$" <<<"$2"' _ "$records" "$step"
check 'SENTRY_PROJECT is created in the EAS env with value wp-mobile' \
  bash -c '[ -n "$1" ] && ! awk -F"\t" "\$2 != \"wp-mobile\"" <<<"$1" | grep -q .' _ "$(rec_of SENTRY_PROJECT)"

echo "# 2. SENTRY_AUTH_TOKEN is created with secret or sensitive visibility, never plaintext"
tok="$(rec_of SENTRY_AUTH_TOKEN)"
check 'SENTRY_AUTH_TOKEN is created in the EAS env' test -n "$tok"
check 'every SENTRY_AUTH_TOKEN creation uses --visibility secret or sensitive' \
  bash -c '[ -n "$1" ] && ! awk -F"\t" "\$3 != \"secret\" && \$3 != \"sensitive\"" <<<"$1" | grep -q .' _ "$tok"
check 'the token value comes from secrets.SENTRY_AUTH_TOKEN (inline, or "$SENTRY_AUTH_TOKEN" mapped in the step env)' bash -c '
  [ -n "$1" ] || exit 1
  while IFS=$'"'"'\t'"'"' read -r _ v _; do
    grep -Eq "^\\\$\\{\\{[[:space:]]*secrets\.SENTRY_AUTH_TOKEN[[:space:]]*\\}\\}$" <<<"$v" && continue
    grep -Eq "^\\\$\\{?SENTRY_AUTH_TOKEN\\}?$" <<<"$v" && grep -Eq "^[[:space:]]+SENTRY_AUTH_TOKEN:[[:space:]]*\\\$\\{\\{[[:space:]]*secrets\.SENTRY_AUTH_TOKEN[[:space:]]*\\}\\}[[:space:]]*$" <<<"$2" && continue
    exit 1
  done <<<"$1"' _ "$tok" "$step"

echo "# 3. SENTRY_ALLOW_FAILURE is true in the EAS env"
check 'SENTRY_ALLOW_FAILURE is created in the EAS env with value true (only)' \
  bash -c '[ -n "$1" ] && ! awk -F"\t" "\$2 != \"true\"" <<<"$1" | grep -q .' _ "$(rec_of SENTRY_ALLOW_FAILURE)"

echo "# 4. the token is never printed and never plaintext"
check 'no echo/printf/tee/cat line or $GITHUB_* write mentions SENTRY_AUTH_TOKEN (whole workflow)' \
  bash -c '! grep -E "(^|[^A-Za-z_])(echo|printf|tee|cat)([^A-Za-z_]|$)|GITHUB_(STEP_SUMMARY|OUTPUT|ENV)" "$1" | grep -q "SENTRY_AUTH_TOKEN"' _ "$WF"
check 'no --visibility plaintext line in the step mentions SENTRY_AUTH_TOKEN or a secrets.* expression' \
  bash -c '! grep -E -- "--visibility[ =]\"?plaintext" <<<"$1" | grep -Eq "SENTRY_AUTH_TOKEN|secrets\."' _ "$step"
check 'no `for … in` list in the step carries SENTRY_AUTH_TOKEN or a secrets.* expression' \
  bash -c '! grep -E "(^|[ ;])for [A-Za-z_]+ in " <<<"$1" | grep -Eq "SENTRY_AUTH_TOKEN|secrets\."' _ "$step"
check 'the step has no set -x / bash -x (would trace the token)' \
  bash -c '! grep -Eq "(set|bash|sh)[[:space:]]+-[a-wyz]*x" <<<"$1"' _ "$step"
check 'the SENTRY_AUTH_TOKEN creation has no --json (output could carry the value)' \
  bash -c '[ -n "$1" ] && ! awk -F"\t" "\$5 ~ /j/" <<<"$1" | grep -q .' _ "$tok"
check 'SENTRY_AUTH_TOKEN is not set at workflow or job level env' \
  bash -c '! grep -Eq "^ {2}(  )?SENTRY_AUTH_TOKEN:" "$1"' _ "$WF"

echo "# 5. creation flags, existing lines, order"
for n in SENTRY_ORG SENTRY_PROJECT SENTRY_AUTH_TOKEN SENTRY_ALLOW_FAILURE; do
  check "$n creation targets \"\$ENVNAME\", is --non-interactive and overwrites (env:set or env:create --force)" \
    bash -c '[ -n "$1" ] && ! awk -F"\t" "!(\$5 ~ /e/ && \$5 ~ /n/ && (\$5 ~ /f/ || \$5 ~ /s/))" <<<"$1" | grep -q .' _ "$(rec_of "$n")"
done
check 'EXPO_PUBLIC_SUPABASE_URL is still created from ${{ vars.SUPABASE_URL }}' \
  bash -c 'awk -F"\t" "\$2 ~ /^\\$\\{\\{ *vars\\.SUPABASE_URL *\\}\\}$/" <<<"$1" | grep -q .' _ "$(rec_of EXPO_PUBLIC_SUPABASE_URL)"
check 'EXPO_PUBLIC_SUPABASE_ANON_KEY is still created from ${{ vars.SUPABASE_ANON_KEY }}' \
  bash -c 'awk -F"\t" "\$2 ~ /^\\$\\{\\{ *vars\\.SUPABASE_ANON_KEY *\\}\\}$/" <<<"$1" | grep -q .' _ "$(rec_of EXPO_PUBLIC_SUPABASE_ANON_KEY)"
check 'EXPO_PUBLIC_SENTRY_DSN is still created from ${{ vars.SENTRY_DSN_MOBILE }}' \
  bash -c 'awk -F"\t" "\$2 ~ /^\\$\\{\\{ *vars\\.SENTRY_DSN_MOBILE *\\}\\}$/" <<<"$1" | grep -q .' _ "$(rec_of EXPO_PUBLIC_SENTRY_DSN)"
check 'the step still runs eas-cli@27.11.0 build -p android --profile "$PROFILE" --non-interactive --no-wait' \
  grep -Eq 'npx --yes eas-cli@27\.11\.0 build -p android --profile "\$PROFILE" --non-interactive --no-wait' <<<"$step"
check 'every EAS env creation comes before eas build' \
  bash -c '[ -n "$2" ] && [ -n "$1" ] && ! awk -F"\t" -v b="$2" "\$4 >= b" <<<"$1" | grep -q .' _ "$records" "$build_line_no"

if [ "$fail" = 0 ]; then echo "eas-build-sentry: all cases pass"; else echo "eas-build-sentry: FAILURES"; fi
exit "$fail"
