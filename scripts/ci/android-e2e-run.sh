#!/usr/bin/env bash
# Runs the Maestro Android e2e suite inside reactivecircus/android-emulator-runner (#21).
# The runner executes each `script:` line as a separate `sh -c`, so the capture +
# exit-code logic lives here. The emulator is torn down when this script returns,
# so device state and logcat are captured before exiting with Maestro's exit code.
set -u

out=test-results
mkdir -p "$out"

device_state() {
  {
    echo "# $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "## airplane_mode_on"
    adb shell settings get global airplane_mode_on
    echo "## dumpsys connectivity (head -40)"
    adb shell dumpsys connectivity | head -40
  } > "$out/$1" 2>&1 || true
}

adb install -r apps/mobile/android/app/build/outputs/apk/release/app-release.apk || exit $?

device_state device-state-pre.txt

maestro --version || true
# SUPABASE_URL / SERVICE_ROLE_KEY: the EPHEMERAL local stack exported by android-e2e.yml (never a hosted
# key); used only by .maestro/scripts/fixture-role.js, which refuses non-localhost URLs (02 step 14).
maestro test apps/mobile/.maestro \
  -e FIXTURE_PIN="${FIXTURE_PIN}" \
  -e SUPABASE_URL="${SUPABASE_URL:-}" \
  -e SERVICE_ROLE_KEY="${SUPABASE_SERVICE_ROLE_KEY:-}" \
  --format junit --output "$out/junit-android-e2e.xml" \
  --debug-output "$out/maestro"
rc=$?

device_state device-state-post.txt
adb logcat -d > "$out/logcat.txt" 2>&1 || true

exit "$rc"
