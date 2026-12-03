#!/usr/bin/env bash
# 03 AC-28 (plan A1, characterization; expected GREEN on current code). 03-B ships to existing APKs by EAS Update only,
# so the Android native side must equal the 02 release build (baseline commit d09a6ad, re-checked at the 03 plan HEAD).
#   1. expo.version = "1.0.0" and expo.runtimeVersion.policy = "appVersion" (apps/mobile/app.json).
#   2. Native dependency snapshot = __fixtures__/mobile-native-02.json, always: every apps/mobile dependency that ships
#      native code (package has android/, expo-module.config.json or react-native.config.js) with its package.json range
#      and installed version, plus app.json `plugins`.
#   3. Expo fingerprint, exactly `pnpm --filter @wp/mobile exec expo-updates fingerprint:generate --platform android`
#      (plan N3) = __fixtures__/mobile-fingerprint-02.json `hash`. CLI not installed → prints FALLBACK and checks 1–2 only
#      (spec AC-28 fallback); a CLI that is installed but fails is a failure, never a fallback.
# Recording helper (tester only): `--print-snapshot` prints check 2's current value as JSON. WP_REPO_ROOT overrides the
# repo root (used to record from a worktree at the baseline commit).
set -euo pipefail
root="${WP_REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
fixtures="$(cd "$(dirname "$0")" && pwd)/__fixtures__"
mobile="$root/apps/mobile"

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

if [ "${1:-}" = "--print-snapshot" ]; then snapshot; exit 0; fi

fail() { echo "mobile-native-unchanged: FAIL $*"; exit 1; }

# 1. App version and runtime policy (existing APKs accept an update only for the same runtime version).
version="$(node -e 'const a=require(process.argv[1]).expo; process.stdout.write(`${a.version}|${a.runtimeVersion?.policy}`)' "$mobile/app.json")"
[ "$version" = "1.0.0|appVersion" ] || fail "expo.version|runtimeVersion.policy = '$version', expected '1.0.0|appVersion'"
echo "mobile-native-unchanged: ok expo.version = 1.0.0, runtimeVersion.policy = appVersion"

# 2. Native dependency + plugin snapshot (always checked, FALLBACK or not).
current="$(snapshot)" || fail "could not build the native dependency snapshot"
node -e '
  const assert = require("node:assert");
  const want = require(process.argv[1]);
  const got = JSON.parse(process.argv[2]);
  try { assert.deepStrictEqual(got, want); } catch (e) { console.error(e.message); process.exit(1); }
' "$fixtures/mobile-native-02.json" "$current" || fail "native deps / app.json plugins differ from __fixtures__/mobile-native-02.json"
echo "mobile-native-unchanged: ok native deps + app.json plugins = mobile-native-02.json"

# 3. Expo native fingerprint (preferred proof: also covers config fields, autolinked transitive modules, patches).
if [ ! -x "$mobile/node_modules/.bin/expo-updates" ]; then
  echo "mobile-native-unchanged: FALLBACK expo-updates CLI not installed; fingerprint not checked (snapshot only)"
  exit 0
fi
want_hash="$(node -e 'process.stdout.write(require(process.argv[1]).hash)' "$fixtures/mobile-fingerprint-02.json")"
out="$(cd "$root" && env -u WP_E2E pnpm --filter @wp/mobile exec expo-updates fingerprint:generate --platform android)" \
  || fail "fingerprint:generate exited non-zero (CLI installed, so this is not a FALLBACK)"
got_hash="$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).hash))' "$out")" \
  || fail "fingerprint:generate printed no JSON"
[ "$got_hash" = "$want_hash" ] || fail "fingerprint $got_hash != baseline $want_hash (mobile-fingerprint-02.json, d09a6ad)"
echo "mobile-native-unchanged: ok fingerprint = $want_hash (mobile-fingerprint-02.json)"
