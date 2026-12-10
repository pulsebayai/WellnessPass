#!/usr/bin/env bash
# maint android-e2e-speed §4.1 / §5 / §7 S3 (owner 10 Dec 2026; sdlc/maint/android-e2e-speed.md): static checks of the
# E2E APK cache, NDK pre-install and flow-subset wiring in .github/workflows/android-e2e.yml.
# Cases (one ok/FAIL line each; exit non-zero on any FAIL):
#   1. step `Fingerprint E2E APK inputs`: id fp, run `bash scripts/ci/android-e2e-fingerprint.sh`, no env:, no ${{ }}.
#   2. step `Restore E2E APK`: id apk, actions/cache/restore@v4, if cacheable == 'true', path .e2e-apk,
#      key ${{ steps.fp.outputs.key }}; no restore-keys / fail-on-cache-miss / lookup-only.
#   3. step `Restore Android NDK`: id ndk, actions/cache/restore@v4, if (APK miss && ndk known), NDK path and key.
#   4. step `Install Android NDK (verified)`: same if, run `bash scripts/ci/android-e2e-apk.sh ndk "${NDK_VERSION}"`,
#      env NDK_VERSION: ${{ steps.fp.outputs.ndk }}.
#   5. exactly one gradle/actions/setup-gradle@v4 step, with if APK miss.
#   6. step `Build release APK (E2E variant)`: id build, if APK miss, working-directory apps/mobile, the five env lines
#      unchanged, run = prebuild line + gradle line with --build-cache.
#   7. step `Verify E2E APK`: id verify, no if:, run `bash scripts/ci/android-e2e-apk.sh verify --hit "${APK_HIT}"`,
#      env APK_HIT: ${{ steps.apk.outputs.cache-hit == 'true' }}.
#   8. step `Save E2E APK`: actions/cache/save@v4, exact if, path .e2e-apk, key fp, continue-on-error: true.
#   9. step `Save Android NDK`: actions/cache/save@v4, exact if (main only), NDK path/key, continue-on-error: true.
#  10. step `Select Maestro flows`: id flows, run `bash scripts/ci/android-e2e-flows.sh`, env WP_FLOWS exact.
#  11. order: setup-java < seed-fixtures < fp < apk < ndk < ndk install < setup-gradle < build < verify < save apk <
#      save ndk < flows < Install Maestro < Run Maestro on emulator.
#  12. no restore-keys anywhere in the file; no combined actions/cache@; every `key:` of a `.e2e-apk` step is
#      ${{ steps.fp.outputs.key }} and exactly two steps use path .e2e-apk.
#  13. no other workflow mentions wp-e2e-apk- or .e2e-apk.
#  14. inputs.flows only on the WP_FLOWS line; no github.event.inputs; no ${{ in the run: of the new steps.
#  15. on.workflow_dispatch.inputs.flows (type string, required false, default ''); workflow_call has no flows input.
#  16. upload-artifact name: results-android-e2e${{ steps.flows.outputs.scope == 'subset' && '-SUBSET' || '' }},
#      still if: always().
# `if:` values may be written bare or wrapped in ${{ }}. Steps = the job's list items at six-space indent `      - `
# (a comment between steps belongs to the step above it, as in regression-wiring.test.sh). No secret is read or printed.
# Red at the test commit: none of the new steps exist yet.
set -uo pipefail
export LC_ALL=C
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WF="$ROOT/.github/workflows/android-e2e.yml"
WF_DIR="$ROOT/.github/workflows"
SCAN_HOOK_VAR="EXPO_PUBLIC_WP_SCAN_HOOK"
fail=0
ok()  { echo "ok   S3.$1"; }
bad() { echo "FAIL S3.$1${2:+ — $2}"; fail=1; }

[ -f "$WF" ] || { echo "FAIL S3 android-e2e.yml not found"; exit 1; }

# Step blocks: "<step no>\t<line>" for every line from `    steps:` to the end of the file (single job).
STEPS="$(awk '
  /^    steps:[[:space:]]*$/ { in_steps = 1; next }
  in_steps && /^      - / { n++ }
  in_steps && n > 0 { printf "%d\t%s\n", n, $0 }
' "$WF")"
nsteps="$(printf '%s\n' "$STEPS" | awk -F'\t' 'END { print $1 + 0 }')"
block() { printf '%s\n' "$STEPS" | awk -F'\t' -v n="$1" '$1 == n { sub(/^[0-9]+\t/, ""); print }'; }
# Step number whose block has a line matching ERE $1 (first, empty if none).
# (the regex is passed through ENVIRON, not -v, so awk does not rewrite its backslash escapes)
step_where() { printf '%s\n' "$STEPS" | RE="$1" awk -F'\t' '{ t = $0; sub(/^[0-9]+\t/, "", t) } t ~ ENVIRON["RE"] { print $1; exit }'; }
count_where() { printf '%s\n' "$STEPS" | RE="$1" awk -F'\t' '{ t = $0; sub(/^[0-9]+\t/, "", t) } t ~ ENVIRON["RE"] { s[$1] = 1 } END { n = 0; for (k in s) n++; print n }'; }
by_name() { step_where "^      (- |  )name: $(printf '%s' "$1" | sed 's/[][\.*^$()+?{}|]/\\&/g')[[:space:]]*$"; }
has_line() { grep -Fxq -- "$2" <<<"$1"; }                    # exact line (with indent)
has_re()   { grep -Eq -- "$2" <<<"$1"; }
# if: line of a block equals EXPR, bare or as ${{ EXPR }}
if_is() {
  local b="$1" e="$2"
  grep -Fxq -- "        if: $e" <<<"$b" || grep -Fxq -- "        if: \${{ $e }}" <<<"$b" \
    || grep -Fxq -- "      - if: $e" <<<"$b" || grep -Fxq -- "      - if: \${{ $e }}" <<<"$b"
}
# with: entry `name: value` in block or flow style
with_has() { grep -Eq -- "(^|[{ ,])$2: $(printf '%s' "$3" | sed 's/[][\.*^$()+?{}|]/\\&/g')([ ,}]|$)" <<<"$1"; }
# run: text of a block (the run line and its indented continuation)
run_text() { awk '
  /^      (- |  )run:/ { on = 1; print; next }
  on && /^          / { print; next }
  on { on = 0 }
' <<<"$1"; }

MISS="steps.apk.outputs.cache-hit != 'true'"
NDK_IF="$MISS && steps.fp.outputs.ndk != 'unknown'"
NDK_PATH='/usr/local/lib/android/sdk/ndk/${{ steps.fp.outputs.ndk }}'
NDK_KEY='android-ndk-${{ steps.fp.outputs.ndk }}-${{ runner.os }}-${{ runner.arch }}'
FP_KEY='${{ steps.fp.outputs.key }}'

# 1
s_fp="$(by_name 'Fingerprint E2E APK inputs')"
if [ -z "$s_fp" ]; then bad 1 "step 'Fingerprint E2E APK inputs' missing"; else
  b="$(block "$s_fp")"; r=""
  has_line "$b" "        id: fp" || r="no id: fp"
  has_re "$b" '^      (- |  )run: bash scripts/ci/android-e2e-fingerprint\.sh[[:space:]]*$' || r="${r:+$r; }run line"
  has_re "$b" '^        env:' && r="${r:+$r; }has env:"
  has_re "$b" '\$\{\{' && r="${r:+$r; }has \${{ }}"
  [ -z "$r" ] && ok "1 fingerprint step" || bad 1 "$r"
fi

# 2
s_apk="$(by_name 'Restore E2E APK')"
if [ -z "$s_apk" ]; then bad 2 "step 'Restore E2E APK' missing"; else
  b="$(block "$s_apk")"; r=""
  has_line "$b" "        id: apk" || r="no id: apk"
  has_re "$b" '^      (- |  )uses: actions/cache/restore@v4[[:space:]]*$' || r="${r:+$r; }uses"
  if_is "$b" "steps.fp.outputs.cacheable == 'true'" || r="${r:+$r; }if"
  with_has "$b" path .e2e-apk || r="${r:+$r; }path"
  with_has "$b" key "$FP_KEY" || r="${r:+$r; }key"
  has_re "$b" 'restore-keys|fail-on-cache-miss|lookup-only' && r="${r:+$r; }forbidden input"
  [ -z "$r" ] && ok "2 restore E2E APK" || bad 2 "$r"
fi

# 3
s_ndk="$(by_name 'Restore Android NDK')"
if [ -z "$s_ndk" ]; then bad 3 "step 'Restore Android NDK' missing"; else
  b="$(block "$s_ndk")"; r=""
  has_line "$b" "        id: ndk" || r="no id: ndk"
  has_re "$b" '^      (- |  )uses: actions/cache/restore@v4[[:space:]]*$' || r="${r:+$r; }uses"
  if_is "$b" "$NDK_IF" || r="${r:+$r; }if"
  with_has "$b" path "$NDK_PATH" || r="${r:+$r; }path"
  with_has "$b" key "$NDK_KEY" || r="${r:+$r; }key"
  has_re "$b" 'restore-keys' && r="${r:+$r; }restore-keys"
  [ -z "$r" ] && ok "3 restore NDK" || bad 3 "$r"
fi

# 4
s_ndki="$(by_name 'Install Android NDK (verified)')"
if [ -z "$s_ndki" ]; then bad 4 "step 'Install Android NDK (verified)' missing"; else
  b="$(block "$s_ndki")"; r=""
  if_is "$b" "$NDK_IF" || r="if"
  has_re "$b" '^      (- |  )run: bash scripts/ci/android-e2e-apk\.sh ndk "\$\{NDK_VERSION\}"[[:space:]]*$' || r="${r:+$r; }run line"
  with_has "$b" NDK_VERSION '${{ steps.fp.outputs.ndk }}' || r="${r:+$r; }env NDK_VERSION"
  [ -z "$r" ] && ok "4 install NDK (verified)" || bad 4 "$r"
fi

# 5
n_gradle="$(count_where '^      (- |  )uses: gradle/actions/setup-gradle@v4')"
s_gradle="$(step_where '^      (- |  )uses: gradle/actions/setup-gradle@v4')"
if [ "$n_gradle" != 1 ]; then bad 5 "expected exactly one setup-gradle step, found $n_gradle"; else
  if_is "$(block "$s_gradle")" "$MISS" && ok "5 setup-gradle only on APK miss" || bad 5 "setup-gradle if: is not '$MISS'"
fi

# 6
s_build="$(by_name 'Build release APK (E2E variant)')"
if [ -z "$s_build" ]; then bad 6 "build step missing"; else
  b="$(block "$s_build")"; r=""
  has_line "$b" "        id: build" || r="no id: build"
  if_is "$b" "$MISS" || r="${r:+$r; }if"
  has_line "$b" "        working-directory: apps/mobile" || r="${r:+$r; }working-directory"
  for l in "          WP_E2E: '1'" "          $SCAN_HOOK_VAR: '1'" "          EXPO_PUBLIC_SUPABASE_URL: http://10.0.2.2:54321" \
           "          NODE_ENV: production" "          SENTRY_DISABLE_AUTO_UPLOAD: 'true'"; do
    has_line "$b" "$l" || r="${r:+$r; }env line '${l#          }'"
  done
  has_line "$b" "          npx expo prebuild -p android --no-install --clean" || r="${r:+$r; }prebuild line"
  has_line "$b" "          cd android && ./gradlew assembleRelease --no-daemon --build-cache -q" || r="${r:+$r; }gradle line (--build-cache)"
  [ -z "$r" ] && ok "6 build step (id, if, env, --build-cache)" || bad 6 "$r"
fi

# 7
s_verify="$(by_name 'Verify E2E APK')"
if [ -z "$s_verify" ]; then bad 7 "step 'Verify E2E APK' missing"; else
  b="$(block "$s_verify")"; r=""
  has_line "$b" "        id: verify" || r="no id: verify"
  has_re "$b" '^      (- |  )if:' && r="${r:+$r; }has if:"
  has_re "$b" '^      (- |  )run: bash scripts/ci/android-e2e-apk\.sh verify --hit "\$\{APK_HIT\}"[[:space:]]*$' || r="${r:+$r; }run line"
  with_has "$b" APK_HIT "\${{ steps.apk.outputs.cache-hit == 'true' }}" || r="${r:+$r; }env APK_HIT"
  [ -z "$r" ] && ok "7 verify step" || bad 7 "$r"
fi

# 8
s_save="$(by_name 'Save E2E APK')"
if [ -z "$s_save" ]; then bad 8 "step 'Save E2E APK' missing"; else
  b="$(block "$s_save")"; r=""
  has_re "$b" '^      (- |  )uses: actions/cache/save@v4[[:space:]]*$' || r="uses"
  if_is "$b" "steps.fp.outputs.cacheable == 'true' && $MISS && steps.build.outcome == 'success' && steps.verify.outcome == 'success'" || r="${r:+$r; }if"
  with_has "$b" path .e2e-apk || r="${r:+$r; }path"
  with_has "$b" key "$FP_KEY" || r="${r:+$r; }key"
  has_line "$b" "        continue-on-error: true" || r="${r:+$r; }continue-on-error"
  [ -z "$r" ] && ok "8 save E2E APK" || bad 8 "$r"
fi

# 9
s_savendk="$(by_name 'Save Android NDK')"
if [ -z "$s_savendk" ]; then bad 9 "step 'Save Android NDK' missing"; else
  b="$(block "$s_savendk")"; r=""
  has_re "$b" '^      (- |  )uses: actions/cache/save@v4[[:space:]]*$' || r="uses"
  if_is "$b" "github.ref == 'refs/heads/main' && steps.fp.outputs.ndk != 'unknown' && steps.ndk.outputs.cache-hit != 'true' && steps.build.outcome == 'success'" || r="${r:+$r; }if"
  with_has "$b" path "$NDK_PATH" || r="${r:+$r; }path"
  with_has "$b" key "$NDK_KEY" || r="${r:+$r; }key"
  has_line "$b" "        continue-on-error: true" || r="${r:+$r; }continue-on-error"
  [ -z "$r" ] && ok "9 save NDK (main only)" || bad 9 "$r"
fi

# 10
s_flows="$(by_name 'Select Maestro flows')"
if [ -z "$s_flows" ]; then bad 10 "step 'Select Maestro flows' missing"; else
  b="$(block "$s_flows")"; r=""
  has_line "$b" "        id: flows" || r="no id: flows"
  has_re "$b" '^      (- |  )run: bash scripts/ci/android-e2e-flows\.sh[[:space:]]*$' || r="${r:+$r; }run line"
  with_has "$b" WP_FLOWS "\${{ github.event_name == 'workflow_dispatch' && inputs.flows || '' }}" || r="${r:+$r; }env WP_FLOWS"
  [ -z "$r" ] && ok "10 select flows step" || bad 10 "$r"
fi

# 11
s_java="$(step_where '^      (- |  )uses: actions/setup-java@')"
s_seed="$(step_where 'node scripts/seed-fixtures\.ts')"
s_maestro_inst="$(by_name 'Install Maestro')"
s_emu="$(by_name 'Run Maestro on emulator')"
order=(java:"$s_java" seed:"$s_seed" fp:"$s_fp" apk:"$s_apk" ndk:"$s_ndk" ndk-install:"$s_ndki" setup-gradle:"$s_gradle"
       build:"$s_build" verify:"$s_verify" save-apk:"$s_save" save-ndk:"$s_savendk" flows:"$s_flows"
       install-maestro:"$s_maestro_inst" emulator:"$s_emu")
prev=0; prev_name=start; r=""
for e in "${order[@]}"; do
  name="${e%%:*}"; n="${e#*:}"
  if [ -z "$n" ]; then r="${r:+$r; }$name missing"; continue; fi
  [ "$n" -gt "$prev" ] || r="${r:+$r; }$name (step $n) not after $prev_name (step $prev)"
  prev="$n"; prev_name="$name"
done
[ -z "$r" ] && ok "11 step order" || bad 11 "$r"

# 12
r=""
grep -q 'restore-keys' "$WF" && r="restore-keys present"
grep -Eq 'uses:[[:space:]]*actions/cache@' "$WF" && r="${r:+$r; }combined actions/cache@ used"
n_store=0
for i in $(seq 1 "$nsteps"); do
  b="$(block "$i")"
  if with_has "$b" path .e2e-apk; then
    n_store=$((n_store + 1))
    keys="$(grep -Eo '(^|[{ ,])key: (\$\{\{[^}]*\}\}|[^,}]*)' <<<"$b" | sed -E 's/^[{ ,]?key: //; s/[[:space:]]+$//')"
    [ "$keys" = "$FP_KEY" ] || r="${r:+$r; }step $i: key for .e2e-apk is '$keys'"
  fi
done
[ "$n_store" = 2 ] || r="${r:+$r; }expected 2 steps with path .e2e-apk, found $n_store"
[ -z "$r" ] && ok "12 exact-key APK cache only" || bad 12 "$r"

# 13
others="$(grep -lE 'wp-e2e-apk-|\.e2e-apk' "$WF_DIR"/*.yml "$WF_DIR"/*.yaml 2>/dev/null | grep -v '/android-e2e\.yml$' || true)"
[ -z "$others" ] && ok "13 no other workflow touches the E2E APK cache" || bad 13 "mentioned in: $(echo $others)"

# 14
r=""
lines_inputs="$(grep -n 'inputs\.flows' "$WF" || true)"
[ "$(grep -c . <<<"$lines_inputs")" = 1 ] && grep -Eq "WP_FLOWS: " <<<"$lines_inputs" \
  || r="inputs.flows must appear only on the WP_FLOWS line (found: $(grep -c . <<<"$lines_inputs"))"
grep -q 'github\.event\.inputs' "$WF" && r="${r:+$r; }github.event.inputs used"
for s in "$s_fp" "$s_ndki" "$s_verify" "$s_flows"; do
  [ -n "$s" ] || continue
  run_text "$(block "$s")" | grep -q '\${{' && r="${r:+$r; }\${{ }} inside run: of step $s"
done
[ -z "$r" ] && ok "14 flows input only via env; no expressions in new run: lines" || bad 14 "$r"

# 15
ON="$(awk '/^on:/ { on = 1; next } on && /^[^[:space:]#]/ { exit } on { print }' "$WF")"
DISPATCH="$(awk '/^  workflow_dispatch:/ { on = 1; next } on && /^  [^[:space:]]/ { exit } on { print }' <<<"$ON")"
CALL="$(awk '/^  workflow_call:/ { on = 1; next } on && /^  [^[:space:]]/ { exit } on { print }' <<<"$ON")"
r=""
grep -Eq '^      flows:' <<<"$DISPATCH" || r="workflow_dispatch has no inputs.flows"
grep -Eq "type: string" <<<"$DISPATCH" || r="${r:+$r; }flows type"
grep -Eq "required: false" <<<"$DISPATCH" || r="${r:+$r; }flows required"
grep -Eq "default: ''" <<<"$DISPATCH" || r="${r:+$r; }flows default"
grep -q 'flows' <<<"$CALL" && r="${r:+$r; }workflow_call declares flows"
[ -z "$r" ] && ok "15 dispatch-only flows input" || bad 15 "$r"

# 16
s_up="$(step_where '^      (- |  )uses: actions/upload-artifact@')"
if [ -z "$s_up" ]; then bad 16 "upload-artifact step missing"; else
  b="$(block "$s_up")"; r=""
  grep -Fq "name: results-android-e2e\${{ steps.flows.outputs.scope == 'subset' && '-SUBSET' || '' }}" <<<"$b" || r="artifact name"
  if_is "$b" "always()" || r="${r:+$r; }if: always()"
  [ -z "$r" ] && ok "16 artifact name marks a subset" || bad 16 "$r"
fi

if [ "$fail" = 0 ]; then echo "android-e2e-speed: all ok"; else echo "android-e2e-speed: FAILURES"; fi
exit "$fail"
