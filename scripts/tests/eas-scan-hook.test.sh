#!/usr/bin/env bash
# 04 B3a (AC-28, UX-AC-27; I-8; D-50): the scanned-URL test route `e2e-scan` exists only in E2E-variant bundles.
#   1. eas.json: only `build.e2e` sets EXPO_PUBLIC_WP_SCAN_HOOK, to "1"; e2e = {"extends":"base","env":{…}} exactly
#      (no channel, N-2); no profile extends e2e (it would inherit the variable).
#   2. Workflows: no workflow except android-e2e.yml sets the variable, and there exactly once, in the env of the
#      step "Build release APK (E2E variant)" next to WP_E2E (Deviation D-1). Scanned: .github/**, scripts/ci/**
#      (deploy.yml eas update/build included), the two package.json files and tracked .env files (Expo CLI loads
#      .env into the bundle env). No workflow builds with `--profile e2e`.
#   3. No `*.test.*` file under apps/mobile/src/app/ (Expo Router would make it a route; the blockList names only
#      app/e2e-scan.tsx).
#   4. Bundle exclusion, ONE case so "absent" alone can never pass: an Android `expo export` (minified, no Hermes
#      bytecode, with source map, --clear) WITHOUT the variable has no `e2e-scan` anywhere in the bundle text and
#      no e2e-scan module in the source map; WITH EXPO_PUBLIC_WP_SCAN_HOOK=1 the router context holds the key
#      "./e2e-scan.tsx" and the map holds apps/mobile/src/app/e2e-scan.tsx. Non-vacuity guard in both exports: the
#      "./index.tsx" key and the src/app/index.tsx module are present. EXPO_OFFLINE=1 (no Expo API calls).
set -uo pipefail
export LC_ALL=C
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MOBILE="$ROOT/apps/mobile"
VAR=EXPO_PUBLIC_WP_SCAN_HOOK
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }

# ---- 1. eas.json -------------------------------------------------------------------------------------------
eas_out="$(node -e '
  const fs = require("fs");
  const j = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const hits = [];
  (function walk(v, p) {
    if (v && typeof v === "object") for (const k of Object.keys(v)) {
      if (k === process.argv[2]) hits.push(p.concat(k).join(".") + "=" + JSON.stringify(v[k]));
      walk(v[k], p.concat(k));
    }
  })(j, []);
  const errs = [];
  if (hits.length !== 1 || hits[0] !== "build.e2e.env." + process.argv[2] + "=\"1\"")
    errs.push("variable set at: " + (hits.join(", ") || "nowhere"));
  const e2e = (j.build || {}).e2e;
  const want = { extends: "base", env: { [process.argv[2]]: "1" } };
  if (JSON.stringify(e2e) !== JSON.stringify(want)) errs.push("build.e2e = " + JSON.stringify(e2e));
  for (const [name, prof] of Object.entries(j.build || {}))
    if (prof && prof.extends === "e2e") errs.push("profile " + name + " extends e2e");
  process.stdout.write(errs.join("; "));
' "$MOBILE/eas.json" "$VAR" 2>&1)"
if [ -z "$eas_out" ]; then
  ok "eas.json: only build.e2e sets $VAR=1; e2e = extends base + env, no channel; nothing extends e2e"
else
  bad "eas.json: only build.e2e sets $VAR=1 ($eas_out)"
fi

# ---- 2. workflows and other build-env sources ----------------------------------------------------------------
WF_DIR="$ROOT/.github"
E2E_WF="$WF_DIR/workflows/android-e2e.yml"
# Non-comment lines naming the variable, in every file that can set a build env.
mapfile -t scan_files < <(
  { find "$WF_DIR" "$ROOT/scripts/ci" -type f 2>/dev/null
    printf '%s\n' "$ROOT/package.json" "$MOBILE/package.json"
    git -C "$ROOT" ls-files -- '.env*' '**/.env*' | sed "s|^|$ROOT/|"
  } | sort -u)
hits="$(for f in "${scan_files[@]}"; do [ -f "$f" ] && grep -nH -- "$VAR" "$f" | grep -Ev '^[^:]+:[0-9]+:[[:space:]]*#'; done)"
nhits="$(printf '%s' "$hits" | grep -c . || true)"
# The env block of the E2E-variant build step: lines after `        env:` up to the next key at ≤ 8 spaces.
STEP_RE='^      - name:[[:space:]]*Build release APK \(E2E variant\)[[:space:]]*$'
step_env="$(PAT="$STEP_RE" awk '
  BEGIN { pat = ENVIRON["PAT"] }
  /^      - / { inb = ($0 ~ pat); inenv = 0; next }
  inb && /^ {0,5}[^ ]/ { inb = 0 }
  inb && /^        env:[[:space:]]*$/ { inenv = 1; next }
  inb && inenv && /^ {0,8}[^ ]/ { inenv = 0 }
  inb && inenv { print }
' "$E2E_WF" 2>/dev/null)"
nsteps="$(grep -Ec "$STEP_RE" "$E2E_WF" 2>/dev/null || true)"
var_line_ok=0
printf '%s\n' "$step_env" | grep -Eq "^          $VAR: ('1'|\"1\"|1)[[:space:]]*$" && var_line_ok=1
wp_e2e_ok=0
printf '%s\n' "$step_env" | grep -Eq "^          WP_E2E: ('1'|\"1\"|1)[[:space:]]*$" && wp_e2e_ok=1
if [ "$nsteps" = 1 ] && [ "$nhits" = 1 ] && [ "$var_line_ok" = 1 ] && [ "$wp_e2e_ok" = 1 ] \
   && printf '%s' "$hits" | grep -q "^$E2E_WF:"; then
  ok "workflows: $VAR set only in android-e2e.yml \"Build release APK (E2E variant)\" env, next to WP_E2E"
else
  bad "workflows: $VAR set only in android-e2e.yml \"Build release APK (E2E variant)\" env, next to WP_E2E (steps=$nsteps, occurrences=$nhits, in step env=$var_line_ok, WP_E2E=$wp_e2e_ok)"
  [ -n "$hits" ] && printf '%s\n' "$hits" | sed "s|^$ROOT/|     |"
fi
if grep -rEn -- "--profile[= ]+[\"']?e2e([\"' ]|$)|PROFILE=[\"']?e2e" "$WF_DIR" "$ROOT/scripts/ci" >/dev/null 2>&1; then
  bad "workflows: no eas build with --profile e2e"
else
  ok "workflows: no eas build with --profile e2e"
fi

# ---- 3. no test file under src/app ---------------------------------------------------------------------------
app_tests="$(find "$MOBILE/src/app" -name '*.test.*' 2>/dev/null)"
if [ -z "$app_tests" ]; then
  ok "no *.test.* file under apps/mobile/src/app/"
else
  bad "no *.test.* file under apps/mobile/src/app/ (found: $(printf '%s' "$app_tests" | sed "s|$ROOT/||g" | tr '\n' ' '))"
fi

# ---- 4. bundle exclusion (one case) --------------------------------------------------------------------------
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# export <label> <env args…>: Android export into $tmp/<label>; prints the bundle path on success.
export_android() {
  local label="$1"; shift
  ( cd "$MOBILE" && env -u WP_E2E -u "$VAR" "$@" EXPO_OFFLINE=1 CI=1 \
      npx expo export --platform android --no-bytecode --dump-sourcemap --clear --output-dir "$tmp/$label" \
      > "$tmp/$label.log" 2>&1 ) || { { echo "     export ($label) failed:"; tail -20 "$tmp/$label.log" | sed 's/^/     /'; } >&2; return 1; }
  local js
  js="$(find "$tmp/$label/_expo/static/js/android" -maxdepth 1 -name '*.js' 2>/dev/null)"
  [ "$(printf '%s\n' "$js" | grep -c .)" = 1 ] || { echo "     export ($label): expected one android .js bundle" >&2; return 1; }
  printf '%s' "$js"
}
# inspect <bundle.js>: prints "<key e2e> <module e2e> <any e2e-scan text> <key index> <module index>" as 0/1.
inspect() {
  node -e '
    const fs = require("fs");
    const js = fs.readFileSync(process.argv[1], "utf8");
    const m = JSON.parse(fs.readFileSync(process.argv[1] + ".map", "utf8"));
    const src = (m.sections || [{ map: m }]).flatMap((s) => s.map.sources || []);
    const has = (re) => (src.some((s) => re.test(s)) ? 1 : 0);
    console.log([
      js.includes("\"./e2e-scan.tsx\"") ? 1 : 0,
      has(/(^|\/)apps\/mobile\/src\/app\/e2e-scan\.tsx$/),
      js.includes("e2e-scan") || src.some((s) => s.includes("e2e-scan")) ? 1 : 0,
      js.includes("\"./index.tsx\"") ? 1 : 0,
      has(/(^|\/)apps\/mobile\/src\/app\/index\.tsx$/),
    ].join(" "));
  ' "$1"
}
EXPORT_LABEL="Android expo export: without $VAR → no e2e-scan route/module; with $VAR=1 → present"
detail=""
if ! js_off="$(export_android without)"; then
  detail="export without the variable failed"
elif ! js_on="$(export_android with "$VAR=1")"; then
  detail="export with the variable failed"
else
  read -r off_key off_mod off_any off_ikey off_imod <<<"$(inspect "$js_off")"
  read -r on_key on_mod on_any on_ikey on_imod <<<"$(inspect "$js_on")"
  [ "$off_ikey$off_imod$on_ikey$on_imod" = 1111 ] || detail+="non-vacuity: index route missing (without: key=$off_ikey module=$off_imod; with: key=$on_ikey module=$on_imod); "
  [ "$off_any" = 0 ] || detail+="without: e2e-scan present (route key=$off_key, module=$off_mod, any text=$off_any); "
  [ "$on_key$on_mod" = 11 ] || detail+="with: e2e-scan route missing (route key=$on_key, module=$on_mod); "
fi
if [ -z "$detail" ]; then ok "$EXPORT_LABEL"; else bad "$EXPORT_LABEL"; echo "     ${detail%; }"; fi

if [ "$fail" = 0 ]; then echo "eas-scan-hook: all ok"; else echo "eas-scan-hook: FAILURES"; exit 1; fi
