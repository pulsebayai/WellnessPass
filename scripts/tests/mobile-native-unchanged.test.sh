#!/usr/bin/env bash
# Android native-side guard. History: 03 AC-28 (plan 03 A1, characterization vs the 02 release build, baseline commit
# d09a6ad). 04 AC-29 / owner-approved test change #27 (stricter, 6 Dec; plan 04 B2): APK 1.1.0 adds exactly `expo-camera`.
# The 02 fixtures stay as history and as the base of the delta check.
#   1. expo.version = "1.1.0" and expo.runtimeVersion.policy = "appVersion" (apps/mobile/app.json).
#   2a. Delta (#27): current native snapshot minus __fixtures__/mobile-native-02.json = exactly `expo-camera`:
#       every 02 native dependency present with the same range and installed version; exactly one added native
#       dependency, `expo-camera`, as an exact pin (x.y.z, no ^/~) with installed = pin; app.json `plugins` = the 02 list
#       (same entries, same order) plus exactly one `["expo-camera", { "cameraPermission": "<text>" }]` entry whose
#       options have exactly the keys cameraPermission (= $camera_text) and recordAudioAndroid (= false; architect b15d38f).
#   2b. Native dependency snapshot = __fixtures__/mobile-native-04.json, always (fixture recorded by the tester at the
#       B2 builder commit, only after 2a is green; the fixture itself must also pass 2a).
#       Snapshot = every apps/mobile dependency that ships native code (package has android/, expo-module.config.json
#       or react-native.config.js) with its package.json range and installed version, plus app.json `plugins`.
#   3. Expo fingerprint, exactly `pnpm --filter @wp/mobile exec expo-updates fingerprint:generate --platform android`
#      (03 plan N3) = __fixtures__/mobile-fingerprint-04.json `hash` (≠ the 02 hash). Never FALLBACK (04 plan B2/B11):
#      a missing expo-updates CLI is a failure, and so is a CLI that is installed but fails.
# Recording helpers (tester only): `--print-snapshot` prints check 2's current value as JSON; `--print-fingerprint`
# prints the current fingerprint as fixture JSON (hash, platform, command, sources; the recorder adds `recordedFrom`).
# WP_REPO_ROOT overrides the repo root (used to record from a worktree at a given commit).
set -euo pipefail
root="${WP_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
fixtures="$(cd "$(dirname "$0")" && pwd)/__fixtures__"
mobile="$root/apps/mobile"
fp_cmd="pnpm --filter @wp/mobile exec expo-updates fingerprint:generate --platform android"
# AC-29 CAMERA text (spec §12 perm.first, straight apostrophes; architect B2 ruling b15d38f).
camera_text="Wellness Pass uses your camera only to read the QR code at your center's counter. It doesn't take or save photos."

snapshot() {
  node - "$mobile" <<'EOF'
const fs = require('node:fs');
const path = require('node:path');
const mobile = process.argv[2];
const pkg = JSON.parse(fs.readFileSync(path.join(mobile, 'package.json'), 'utf8'));
const app = JSON.parse(fs.readFileSync(path.join(mobile, 'app.json'), 'utf8'));
const nativeDependencies = {};
for (const name of Object.keys(pkg.dependencies ?? {}).sort()) {
  const dir = path.join(mobile, 'node_modules', name);
  if (!fs.existsSync(path.join(dir, 'package.json'))) {
    console.error(`mobile-native-unchanged: ${name} is not installed (run pnpm install)`);
    process.exit(2);
  }
  const native = ['android', 'expo-module.config.json', 'react-native.config.js'].some((f) => fs.existsSync(path.join(dir, f)));
  if (!native) continue;
  const installed = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  nativeDependencies[name] = { range: pkg.dependencies[name], installed };
}
process.stdout.write(JSON.stringify({ nativeDependencies, plugins: app.expo.plugins ?? [] }, null, 2) + '\n');
EOF
}

fingerprint() {
  (cd "$root" && env -u WP_E2E -u EXPO_PUBLIC_WP_SCAN_HOOK $fp_cmd)
}

if [ "${1:-}" = "--print-snapshot" ]; then snapshot; exit 0; fi
if [ "${1:-}" = "--print-fingerprint" ]; then
  out="$(fingerprint)"
  node -e '
    const fp = JSON.parse(process.argv[1]);
    process.stdout.write(JSON.stringify({ hash: fp.hash, platform: "android", command: process.argv[2], sources: fp.sources }, null, 2) + "\n");
  ' "$out" "$fp_cmd"
  exit 0
fi

failures=0
fail() { echo "mobile-native-unchanged: FAIL $*"; failures=$((failures + 1)); }
ok() { echo "mobile-native-unchanged: ok $*"; }

# 2a helper: prints one line per violation of the #27 delta rule (nothing = exact delta); $1 label, $2 snapshot JSON.
delta_errors() {
  node -e '
    const assert = require("node:assert");
    const eq = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch { return false; } };
    const [label, base02Path, gotJson, cameraText] = process.argv.slice(1);
    const base = require(base02Path);
    const got = JSON.parse(gotJson);
    const errs = [];
    if (!eq(Object.keys(got).sort(), ["nativeDependencies", "plugins"])) errs.push(`keys = ${Object.keys(got)}, expected nativeDependencies, plugins`);
    const bd = base.nativeDependencies, gd = got.nativeDependencies ?? {};
    if ("expo-camera" in bd) errs.push("mobile-native-02.json already holds expo-camera (wrong base fixture)");
    for (const k of Object.keys(bd)) {
      if (!(k in gd)) errs.push(`native dependency removed: ${k}`);
      else if (!eq(gd[k], bd[k])) errs.push(`native dependency changed: ${k} ${JSON.stringify(bd[k])} -> ${JSON.stringify(gd[k])}`);
    }
    const added = Object.keys(gd).filter((k) => !(k in bd));
    if (added.length === 0) errs.push("native dependency delta ∅, expected exactly [expo-camera]");
    else if (!eq(added, ["expo-camera"])) errs.push(`native dependency delta = [${added.join(", ")}], expected exactly [expo-camera]`);
    if (gd["expo-camera"]) {
      const { range, installed } = gd["expo-camera"];
      if (!/^\d+\.\d+\.\d+$/.test(String(range))) errs.push(`expo-camera range "${range}" is not an exact pin (x.y.z, no ^/~)`);
      if (installed !== range) errs.push(`expo-camera installed ${installed} != pinned ${range}`);
    }
    const plugins = Array.isArray(got.plugins) ? got.plugins : [];
    const name = (p) => (Array.isArray(p) ? p[0] : p);
    const cam = plugins.filter((p) => name(p) === "expo-camera");
    if (cam.length !== 1) errs.push(`app.json plugins hold ${cam.length} expo-camera entries, expected exactly 1`);
    else {
      const opts = Array.isArray(cam[0]) ? cam[0][1] : undefined;
      const text = opts && opts.cameraPermission;
      if (typeof text !== "string" || text.trim() === "") errs.push("expo-camera plugin entry has no cameraPermission (CAMERA) text");
      // Architect B2 ruling (b15d38f) item 4: exactly ["expo-camera", {cameraPermission: <AC-29 text>, recordAudioAndroid: false}].
      if (!Array.isArray(cam[0]) || cam[0].length !== 2) errs.push(`expo-camera plugin entry = ${JSON.stringify(cam[0])}, expected a 2-element array ["expo-camera", {…}]`);
      if (opts === null || typeof opts !== "object" || Array.isArray(opts)) errs.push("expo-camera plugin options are not an object");
      else {
        const keys = Object.keys(opts).sort();
        if (!eq(keys, ["cameraPermission", "recordAudioAndroid"])) errs.push(`expo-camera plugin options keys = [${keys.join(", ")}], expected [cameraPermission, recordAudioAndroid]`);
        if (opts.recordAudioAndroid !== false) errs.push(`expo-camera recordAudioAndroid = ${JSON.stringify(opts.recordAudioAndroid)}, expected false`);
        if (opts.cameraPermission !== cameraText) errs.push(`expo-camera cameraPermission text differs from spec AC-29: ${JSON.stringify(opts.cameraPermission)}`);
      }
    }
    const rest = plugins.filter((p) => name(p) !== "expo-camera");
    if (!eq(rest, base.plugins)) errs.push(`app.json plugins other than expo-camera = ${JSON.stringify(rest)}, expected the 02 list ${JSON.stringify(base.plugins)}`);
    for (const e of errs) console.log(`${label}: ${e}`);
  ' "$1" "$fixtures/mobile-native-02.json" "$2" "$camera_text"
}

# 1. App version and runtime policy (1.0.x APKs accept updates only for runtime 1.0.x; 1.1.0 is a new build).
version="$(node -e 'const a=require(process.argv[1]).expo; process.stdout.write(`${a.version}|${a.runtimeVersion?.policy}`)' "$mobile/app.json")"
if [ "$version" = "1.1.0|appVersion" ]; then ok "expo.version = 1.1.0, runtimeVersion.policy = appVersion"
else fail "expo.version|runtimeVersion.policy = '$version', expected '1.1.0|appVersion'"; fi

# 2a. Exact delta vs the 02 release build (#27).
current="$(snapshot)" || { fail "could not build the native dependency snapshot"; echo "mobile-native-unchanged: $failures failure(s)"; exit 1; }
errs="$(delta_errors current "$current")"
if [ -z "$errs" ]; then ok "native delta vs mobile-native-02.json = exactly expo-camera (exact pin + plugin with CAMERA text)"
else while IFS= read -r line; do fail "delta $line"; done <<<"$errs"; fi

# 2b. Native dependency + plugin snapshot = 04 fixture (always checked).
if [ ! -f "$fixtures/mobile-native-04.json" ]; then
  fail "__fixtures__/mobile-native-04.json not recorded (tester records it with --print-snapshot at the B2 builder commit, after 2a is green)"
else
  ferrs="$(delta_errors fixture "$(cat "$fixtures/mobile-native-04.json")")"
  if [ -n "$ferrs" ]; then while IFS= read -r line; do fail "mobile-native-04.json breaks the #27 delta: $line"; done <<<"$ferrs"; fi
  if node -e '
    const assert = require("node:assert");
    const want = require(process.argv[1]);
    const got = JSON.parse(process.argv[2]);
    try { assert.deepStrictEqual(got, want); } catch (e) { console.error(e.message); process.exit(1); }
  ' "$fixtures/mobile-native-04.json" "$current"; then ok "native deps + app.json plugins = mobile-native-04.json"
  else fail "native deps / app.json plugins differ from __fixtures__/mobile-native-04.json"; fi
fi

# 3. Expo native fingerprint (also covers config fields, autolinked transitive modules, patches). Never FALLBACK.
if [ ! -x "$mobile/node_modules/.bin/expo-updates" ]; then
  fail "expo-updates CLI not installed; the fingerprint must be checked (no FALLBACK from 04-B)"
elif [ ! -f "$fixtures/mobile-fingerprint-04.json" ]; then
  fail "__fixtures__/mobile-fingerprint-04.json not recorded (tester records it with --print-fingerprint at the B2 builder commit; final at B3a)"
else
  want_hash="$(node -e 'const f=require(process.argv[1]); if (f.platform !== "android") process.exit(1); process.stdout.write(String(f.hash))' "$fixtures/mobile-fingerprint-04.json")" \
    || want_hash=""
  hash_02="$(node -e 'process.stdout.write(require(process.argv[1]).hash)' "$fixtures/mobile-fingerprint-02.json")"
  if [ -z "$want_hash" ] || [ "$want_hash" = "undefined" ]; then
    fail "mobile-fingerprint-04.json has no android hash"
  elif [ "$want_hash" = "$hash_02" ]; then
    fail "mobile-fingerprint-04.json hash = the 02 hash $hash_02 (a native change must change the fingerprint)"
  elif ! out="$(fingerprint)"; then
    fail "fingerprint:generate exited non-zero (CLI installed, so this is not a FALLBACK)"
  elif ! got_hash="$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).hash))' "$out")"; then
    fail "fingerprint:generate printed no JSON"
  elif [ "$got_hash" != "$want_hash" ]; then
    fail "fingerprint $got_hash != $want_hash (mobile-fingerprint-04.json)"
  else
    ok "fingerprint = $want_hash (mobile-fingerprint-04.json)"
  fi
fi

if [ "$failures" -gt 0 ]; then echo "mobile-native-unchanged: $failures failure(s)"; exit 1; fi
