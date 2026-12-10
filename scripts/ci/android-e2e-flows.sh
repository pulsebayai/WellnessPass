#!/usr/bin/env bash
# Select Maestro flows for a workflow_dispatch run (maint android-e2e-speed §5, owner 10 Dec 2026).
# Input: env WP_FLOWS only (comma list of flow names = apps/mobile/.maestro/<name>.yaml; empty = all flows).
# config.yaml runs "*.yaml", so a subset is made by deleting the other top-level flow files in the runner's checkout.
# Empty → nothing changes, scope=full. Invalid input → ::error, exit 2, nothing deleted. Valid → scope=subset, a SUBSET
# summary line and a warning, so the run never counts as a full PR, nightly or release run.
# The input is never echoed back (it could carry workflow commands); errors name the item position only.
set -euo pipefail
export LC_ALL=C

top="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
dir="$top/apps/mobile/.maestro"
[ -d "$dir" ] || { echo "::error title=flows::flow directory apps/mobile/.maestro not found"; exit 2; }

shopt -s nullglob
all=()
for f in "$dir"/*.yaml; do
  b="$(basename "$f" .yaml)"
  [ "$b" = config ] || all+=("$b")
done
n_all="${#all[@]}"

out() { if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1" >> "$GITHUB_OUTPUT"; fi; echo "$1"; }
summary() { if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$1" >> "$GITHUB_STEP_SUMMARY"; fi; echo "$1"; }
fail() { echo "::error title=flows::$1"; exit 2; }

raw="${WP_FLOWS:-}"
if [ -z "${raw//[[:space:]]/}" ]; then
  out "scope=full"
  summary "### Android e2e scope: FULL (all $n_all flows)"
  exit 0
fi
[ "${#raw}" -le 1000 ] || fail "input longer than 1000 characters"

selected=()
rest="$raw,"
i=0
while [ -n "$rest" ]; do
  i=$((i + 1))
  item="${rest%%,*}"
  rest="${rest#*,}"
  item="${item#"${item%%[![:space:]]*}"}"
  item="${item%"${item##*[![:space:]]}"}"
  [ -n "$item" ] || fail "item $i is empty"
  [[ "$item" =~ ^[a-z0-9][a-z0-9-]*$ ]] || fail "item $i is not a flow name (lower-case letters, digits, dashes)"
  [ "$item" != config ] || fail "item $i: config is not a flow"
  [ -f "$dir/$item.yaml" ] || fail "item $i: no such flow in apps/mobile/.maestro"
  dup=0
  for s in "${selected[@]}"; do [ "$s" != "$item" ] || dup=1; done
  [ "$dup" = 1 ] || selected+=("$item")
done

for b in "${all[@]}"; do
  keep=0
  for s in "${selected[@]}"; do [ "$s" != "$b" ] || keep=1; done
  [ "$keep" = 1 ] || rm -f -- "$dir/$b.yaml"
done

k="${#selected[@]}"
names="$(IFS=,; echo "${selected[*]}")"
names="${names//,/, }"
out "scope=subset"
summary "### Android e2e scope: SUBSET – NOT a full run ($k of $n_all flows: $names). Does not count for a PR, nightly or release."
echo "::warning title=Android e2e subset::$k of $n_all flows"
