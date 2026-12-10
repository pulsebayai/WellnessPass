#!/usr/bin/env bash
# Input fingerprint of the E2E-variant APK (maint android-e2e-speed §4.2, owner 10 Dec 2026).
# Usage: bash scripts/ci/android-e2e-fingerprint.sh [--out-dir <dir>]   (default .e2e-apk-fp, relative to the repo root)
# Writes <out-dir>/manifest.txt (tracked input files, hashed build env, tool versions) and <out-dir>/status, prints and
# appends to $GITHUB_OUTPUT: key=wp-e2e-apk-v1-<sha256 of manifest.txt>, cacheable=true|false, ndk=<x.y.z|unknown>.
# Fail closed: anything that could make the key miss an input sets cacheable=false (a ::notice, exit 0), so the job
# builds and saves nothing. Env values are hashed, never printed. Exit 2 on a usage error only.
set -euo pipefail
export LC_ALL=C

usage() { echo "usage: bash scripts/ci/android-e2e-fingerprint.sh [--out-dir <dir>]" >&2; exit 2; }
out_dir=".e2e-apk-fp"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --out-dir) [ "$#" -ge 2 ] && [ -n "$2" ] || usage; out_dir="$2"; shift 2 ;;
    *) usage ;;
  esac
done

reasons=()
not_cacheable() { reasons+=("$1"); }

have_git=1
command -v git >/dev/null 2>&1 || { have_git=0; not_cacheable "git missing"; }
if [ "$have_git" = 1 ] && top="$(git rev-parse --show-toplevel 2>/dev/null)"; then
  cd "$top"
else
  [ "$have_git" = 0 ] || not_cacheable "not inside a git work tree"
  have_git=0
fi

mkdir -p "$out_dir"
manifest="$out_dir/manifest.txt"

INPUTS=(apps/mobile packages package.json pnpm-lock.yaml pnpm-workspace.yaml .nvmrc .npmrc tsconfig.base.json patches
  .github/workflows/android-e2e.yml scripts/ci/android-e2e-fingerprint.sh)
EXCLUDES=(':(exclude,glob)apps/mobile/.maestro/**' ':(exclude,glob)apps/mobile/**/*.test.ts'
  ':(exclude,glob)apps/mobile/**/*.test.tsx' ':(exclude,glob)packages/**/*.test.ts' ':(exclude,glob)packages/**/*.test.tsx'
  ':(exclude,glob)**/__fixtures__/**' ':(exclude,glob)**/test-utils/**')
REINCLUDE=(':(glob)apps/mobile/src/app/**')

files=""
if [ "$have_git" = 1 ]; then
  ls_files() { git -c core.quotepath=off ls-files -s -- "$@" | awk -F'\t' '{ split($1, a, " "); print "file " a[1] " " a[2] " " $2 }'; }
  files="$( { ls_files "${INPUTS[@]}" "${EXCLUDES[@]}"; ls_files "${REINCLUDE[@]}"; } | sort -u)"
  dirty="$( { git status --porcelain --untracked-files=all -- "${INPUTS[@]}" "${EXCLUDES[@]}";
              git status --porcelain --untracked-files=all -- "${REINCLUDE[@]}"; })"
  [ -z "$dirty" ] || not_cacheable "modified or untracked input files in the work tree"
fi

# Build-relevant env: names and value hashes only.
envs=""
while IFS= read -r name; do
  if [[ "$name" =~ ^(EXPO_[A-Z0-9_]*|WP_[A-Z0-9_]*|SENTRY_[A-Z0-9_]*|EAS_[A-Z0-9_]*|NODE_ENV)$ ]]; then
    h="$(printf '%s' "${!name}" | sha256sum | cut -d' ' -f1)"
    envs+="env $name sha256:$h"$'\n'
  fi
done < <(compgen -e)
envs="$(printf '%s' "$envs" | sort)"

if command -v node >/dev/null 2>&1; then
  node_v="$(node -p process.version)"
else
  node_v="missing"; not_cacheable "node missing"
fi
if command -v java >/dev/null 2>&1; then
  # first line of `java -version`, skipping JVM "Picked up <VAR>: …" notices (they echo env values)
  java_v="$(java -version 2>&1 | sed -n '/^Picked up /d; p' | sed -n 1p)"
else
  java_v="missing"; not_cacheable "java missing"
fi

ndk="unknown"
toml="apps/mobile/node_modules/react-native/gradle/libs.versions.toml"
if [ -f "$toml" ]; then
  v="$(sed -n 's/^[[:space:]]*ndkVersion[[:space:]]*=[[:space:]]*"\(.*\)"[[:space:]]*$/\1/p' "$toml" | sed -n 1p)"
  if [[ "$v" =~ ^[0-9]+(\.[0-9]+){2}$ ]]; then ndk="$v"; fi
fi
[ "$ndk" != unknown ] || echo "::warning title=e2e apk::NDK version not found; NDK pre-install skipped"

# A workspace: dependency of the app must live under packages/ (the only workspace input hashed above).
if [ -f apps/mobile/package.json ] && [ "$node_v" != missing ]; then
  if ! node -e '
    const fs = require("fs"), path = require("path");
    const pkg = JSON.parse(fs.readFileSync("apps/mobile/package.json", "utf8"));
    const names = new Set();
    for (const d of fs.existsSync("packages") ? fs.readdirSync("packages") : []) {
      const p = path.join("packages", d, "package.json");
      if (fs.existsSync(p)) names.add(JSON.parse(fs.readFileSync(p, "utf8")).name);
    }
    let ok = true;
    for (const k of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const [n, v] of Object.entries(pkg[k] || {})) {
        if (String(v).startsWith("workspace:") && !names.has(n)) ok = false;
      }
    }
    process.exit(ok ? 0 : 1);
  '; then
    not_cacheable "apps/mobile has a workspace: dependency outside packages/"
  fi
fi

{
  echo "wp-e2e-apk-fingerprint v1"
  [ -z "$files" ] || printf '%s\n' "$files"
  [ -z "$envs" ] || printf '%s\n' "$envs"
  echo "tool node $node_v"
  echo "tool java $java_v"
  echo "tool ndk $ndk"
  echo "tool image ${ImageOS:-local}"
} > "$manifest"

key="wp-e2e-apk-v1-$(sha256sum "$manifest" | cut -d' ' -f1)"
n_files="$(grep -c '^file ' "$manifest" || true)"
n_env="$(grep -c '^env ' "$manifest" || true)"
if [ "${#reasons[@]}" = 0 ]; then
  cacheable=true
  echo "ok" > "$out_dir/status"
else
  cacheable=false
  reason="$(IFS=';'; echo "${reasons[*]}")"
  echo "::notice title=e2e apk::not cacheable: $reason"
  echo "$reason" > "$out_dir/status"
fi

outputs="key=$key"$'\n'"cacheable=$cacheable"$'\n'"ndk=$ndk"
printf '%s\n' "$outputs"
if [ -n "${GITHUB_OUTPUT:-}" ]; then printf '%s\n' "$outputs" >> "$GITHUB_OUTPUT"; fi
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  echo "E2E APK fingerprint: $key ($n_files files, $n_env env)" >> "$GITHUB_STEP_SUMMARY"
fi
