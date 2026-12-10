#!/usr/bin/env bash
# E2E APK gate and NDK pre-install (maint android-e2e-speed §4.3, owner 10 Dec 2026). Run from the repo root.
#   verify --hit true|false   the only path from the Actions cache (or this run's build) to the emulator:
#     hit=true   the stored APK is used only if its manifest equals this run's fingerprint byte for byte, its sha256
#                matches apk.sha256 and it carries the E2E marker; then it is copied to the install path.
#     hit=false  this run's build must carry the E2E marker; then it is written to the store (for the save step).
#     Any refusal: one ::error, exit 1, nothing installed or stored. A non-E2E APK is never stored or installed.
#   ndk <x.y.z>   make sure $ANDROID_HOME/ndk/<x.y.z> is a complete install; reinstall with sdkmanager, one retry
#                 (a download retry, not a test retry).
set -euo pipefail
export LC_ALL=C

APK=apps/mobile/android/app/build/outputs/apk/release/app-release.apk
STORE=.e2e-apk
FP=.e2e-apk-fp/manifest.txt
FP_STATUS=.e2e-apk-fp/status
MARKER=e2e-scan

usage() { echo "usage: bash scripts/ci/android-e2e-apk.sh verify --hit true|false | ndk <x.y.z>" >&2; exit 2; }
refuse() { echo "::error title=e2e apk::$1"; exit 1; }
summary() { if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$1" >> "$GITHUB_STEP_SUMMARY"; fi; echo "$1"; }
sha_of() { sha256sum "$1" | cut -d' ' -f1; }
key_of_fp() { echo "wp-e2e-apk-v1-$(sha_of "$FP")"; }

# The E2E-variant bundle keeps the route key of the scanned-URL test route; other variants exclude it at bundle time.
has_marker() {
  local apk="$1" tmp rc=0
  tmp="$(mktemp)"
  unzip -p "$apk" assets/index.android.bundle > "$tmp" 2>/dev/null || rc=1
  if [ "$rc" = 0 ] && [ -s "$tmp" ] && grep -aqF "$MARKER" "$tmp"; then rc=0; else rc=1; fi
  rm -f "$tmp"
  return "$rc"
}

verify() {
  local hit="$1"
  [ -f "$FP" ] || refuse "fingerprint manifest $FP missing"
  local key
  key="$(key_of_fp)"
  if [ "$hit" = true ]; then
    for f in app-release.apk manifest.txt apk.sha256; do
      [ -f "$STORE/$f" ] || refuse "cached APK store lacks $f"
    done
    cmp -s "$STORE/manifest.txt" "$FP" || refuse "cached APK manifest differs from this run's fingerprint"
    local want
    want="$(sed -n 1p "$STORE/apk.sha256" | cut -d' ' -f1)"
    [ -n "$want" ] && [ "$(sha_of "$STORE/app-release.apk")" = "$want" ] || refuse "cached APK sha256 mismatch"
    has_marker "$STORE/app-release.apk" || refuse "cached APK has no E2E marker"
    mkdir -p "$(dirname "$APK")"
    cp "$STORE/app-release.apk" "$APK"
    summary "E2E APK: cache hit ($key)"
  else
    [ -f "$APK" ] || refuse "no APK built at $APK"
    has_marker "$APK" || refuse "built APK has no E2E marker"
    rm -rf "$STORE"
    mkdir "$STORE"
    cp "$APK" "$STORE/app-release.apk"
    cp "$FP" "$STORE/manifest.txt"
    echo "$(sha_of "$STORE/app-release.apk")  app-release.apk" > "$STORE/apk.sha256"
    local status=ok
    [ ! -f "$FP_STATUS" ] || status="$(sed -n 1p "$FP_STATUS")"
    if [ "$status" = ok ]; then
      summary "E2E APK: built and stored ($key)"
    else
      summary "E2E APK: built, not cached ($status)"
    fi
  fi
}

ndk_ok() {
  local d="$1" v="$2"
  [ -f "$d/source.properties" ] && [ -x "$d/ndk-build" ] \
    && grep -Eq "^Pkg\.Revision[[:space:]]*=[[:space:]]*${v//./\\.}[[:space:]]*$" "$d/source.properties"
}

ndk() {
  local v="$1"
  [[ "$v" =~ ^[0-9]+(\.[0-9]+){2}$ ]] || usage
  local sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
  [ -n "$sdk" ] || refuse "ANDROID_HOME not set"
  local d="$sdk/ndk/$v" mgr="$sdk/cmdline-tools/latest/bin/sdkmanager"
  if ndk_ok "$d" "$v"; then
    summary "Android NDK $v: present"
    return 0
  fi
  local attempt
  for attempt in 1 2; do
    rm -rf "$d"
    echo "Installing NDK $v (attempt $attempt)"
    "$mgr" --install "ndk;$v" < <(yes) > /tmp/sdkmanager-ndk.log 2>&1 || true
    if ndk_ok "$d" "$v"; then
      summary "Android NDK $v: installed (attempt $attempt)"
      return 0
    fi
    tail -20 /tmp/sdkmanager-ndk.log || true
  done
  rm -rf "$d"
  refuse "NDK $v install failed twice"
}

[ "$#" -ge 1 ] || usage
case "$1" in
  verify)
    [ "$#" = 3 ] && [ "$2" = --hit ] || usage
    case "$3" in true|false) verify "$3" ;; *) usage ;; esac ;;
  ndk)
    [ "$#" = 2 ] || usage
    ndk "$2" ;;
  *) usage ;;
esac
