#!/usr/bin/env bash
# Runs the Maestro Android e2e suite inside reactivecircus/android-emulator-runner (#21).
# The runner executes each `script:` line as a separate `sh -c`, so the capture +
# exit-code logic lives here. The emulator is torn down when this script returns,
# so device state and logcat are captured before exiting with Maestro's exit code.
# 04 B10c (issue #44; plan A-47 as amended, D-52): diagnostics only. Readiness wait (report-only), logcat stream,
# focus/pid sampler, timestamped Maestro output, screenshot copy and scripts/ci/android-e2e-diag.ts observe and report;
# none of them changes the outcome: the script always exits with Maestro's code. No errexit on purpose.
# This script never starts, stops, clears or relaunches the app (no warm-up, no retry).
# Issue #44 fix (sdlc/product/references/issue-44-fix-design.md, owner approved 8 Dec): scripts/ci/android-e2e-guard.ts
# runs in the background on 127.0.0.1:54390. Flows call its /settle (via SETTLE_URL) between clearState and launchApp;
# it relaunches the app once only on the `remove task` launch-race signature (`#44 relaunch`, cap 3) and never clears
# or stops it. Its log ($out/guard.txt) feeds the diag summary (relaunch= settle_timeout=).
set -u

out=test-results
mkdir -p "$out" "$out/screenshots"

device_state() {
  {
    echo "# $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "## airplane_mode_on"
    adb shell settings get global airplane_mode_on
    echo "## dumpsys connectivity (head -40)"
    adb shell dumpsys connectivity | head -40
  } > "$out/$1" 2>&1 || true
}

# (1) Readiness wait, report-only: records the device state at suite start; a timeout warns and the run continues.
ready_start=$SECONDS
ready=0
while [ $((SECONDS - ready_start)) -lt 180 ]; do
  if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] \
    && [ "$(adb shell getprop dev.bootcomplete 2>/dev/null | tr -d '\r')" = 1 ] \
    && adb shell pm path android > /dev/null 2>&1 \
    && [ "$(adb shell settings get global device_provisioned 2>/dev/null | tr -d '\r')" = 1 ]; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" = 1 ]; then
  adb shell wm dismiss-keyguard > /dev/null 2>&1 || true
  echo "readiness: ok after $((SECONDS - ready_start)) s"
else
  echo "::warning title=#44 readiness::emulator not ready after 180 s"
fi

# (2) Logcat stream and focus/pid sampler in the background (never uiautomator: it would take Maestro's UiAutomation).
adb logcat -G 16M > /dev/null 2>&1 || true
adb logcat -v threadtime,UTC,year -b main,system,crash,events > "$out/logcat-stream.txt" 2>&1 &
logcat_pid=$!
while true; do
  {
    echo "== $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    adb shell dumpsys window 2>/dev/null | grep -E 'mCurrentFocus|mFocusedApp'
    adb shell pidof com.pulsebay.wellnesspass 2>/dev/null
  } >> "$out/focus.txt" 2>&1
  sleep 5
done &
focus_pid=$!

# (3) #44 guard: loopback settle helper + guarded relaunch (logs to $out/guard.txt; a bind failure only warns).
node scripts/ci/android-e2e-guard.ts --logcat "$out/logcat-stream.txt" --port 54390 --log "$out/guard.txt" --package com.pulsebay.wellnesspass &
guard_pid=$!

adb install -r apps/mobile/android/app/build/outputs/apk/release/app-release.apk || exit $?

device_state device-state-pre.txt

# Prefixes every line with the UTC time it was printed (the diag script derives each flow's window from it).
stamp_lines() {
  while IFS= read -r line || [ -n "$line" ]; do
    printf '%s %s\n' "$(date -u +%H:%M:%S)" "$line"
  done
}

stamp="$out/.maestro-start.stamp"
touch "$stamp"

maestro --version || true
# SUPABASE_URL / SERVICE_ROLE_KEY: the EPHEMERAL local stack exported by android-e2e.yml (never a hosted
# key); used only by .maestro/scripts/fixture-role.js, which refuses non-localhost URLs (02 step 14).
maestro test apps/mobile/.maestro \
  -e FIXTURE_PIN="${FIXTURE_PIN}" \
  -e SUPABASE_URL="${SUPABASE_URL:-}" \
  -e SERVICE_ROLE_KEY="${SUPABASE_SERVICE_ROLE_KEY:-}" \
  -e SETTLE_URL="http://127.0.0.1:54390" \
  --format junit --output "$out/junit-android-e2e.xml" \
  --debug-output "$out/maestro" 2>&1 | stamp_lines | tee "$out/maestro-console.txt"
rc=${PIPESTATUS[0]}

# (5) Stop the background jobs (failures ignored).
kill "$focus_pid" "$logcat_pid" "$guard_pid" > /dev/null 2>&1 || true
wait "$focus_pid" "$logcat_pid" "$guard_pid" > /dev/null 2>&1 || true

device_state device-state-post.txt
adb logcat -d > "$out/logcat.txt" 2>&1 || true

# (6) Maestro's screenshots (failure shots included) newer than the stamp → $out/screenshots.
for dir in "$PWD" "$HOME/.maestro"; do
  [ -d "$dir" ] || continue
  find "$dir" \( -name node_modules -o -path "$PWD/$out" -o -name test-results \) -prune -o \
    -type f -name '*.png' -newer "$stamp" -print 2>/dev/null \
    | while IFS= read -r f; do cp -f "$f" "$out/screenshots/" 2>/dev/null || true; done
done

# (7) Job-log diagnostics (report-only).
node scripts/ci/android-e2e-diag.ts --console "$out/maestro-console.txt" --logcat "$out/logcat-stream.txt" --focus "$out/focus.txt" --debug "$out/maestro" --shots "$out/screenshots" --package com.pulsebay.wellnesspass --guard "$out/guard.txt"
drc=$?
if [ "$drc" -ne 0 ]; then
  echo "::warning title=#44 diag::diag script exited $drc"
fi

# (8) Always Maestro's code.
exit "$rc"
