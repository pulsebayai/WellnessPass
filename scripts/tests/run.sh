#!/usr/bin/env bash
# Runs shell-level and node:test tests (tester-owned) under scripts/tests
# Modes (05 A19b, plan Deviation D-12; architecture.md release policy 1):
#   (no argument)  every *.test.sh, then node --test over every ./*.test.ts -> test-results/junit-scripts.xml
#                  (what `pnpm test` runs locally: the whole suite; unchanged from before A19b)
#   fast           every *.test.sh, then node --test over ./*.test.ts minus exactly ./seed-volume-guard.test.ts
#                  -> test-results/junit-scripts.xml (CI unit job, via `pnpm test:unit`)
#   volume <1|2>   only ./seed-volume-guard.test.ts, one shard: shard 1 runs the tests whose name matches
#                  VOLUME_SHARD_RE (--test-name-pattern), shard 2 the others (--test-skip-pattern, same variable), so
#                  every test runs in exactly one shard -> test-results/junit-scripts-volume-<n>.xml; no *.test.sh
# Guards: the volume file must exist (fast and volume modes); a volume shard that ran 0 tests fails; any other
# mode or shard exits 2 with a usage line.
set -euo pipefail
cd "$(dirname "$0")"
shopt -s nullglob

VOLUME_FILE=./seed-volume-guard.test.ts
# 07 rebalance (owner 13 Dec 10:58, #106; durations of run 49020887613): + T17 and reconcile07 move to shard 1
# (≈ 543 s vs 557 s; 13 + 36 = 49 tests, each once)
VOLUME_SHARD_RE='T1[0-4]|catalog|T17|reconcile07'
REPORTERS=(--test-reporter=spec --test-reporter=junit --test-reporter-destination=stdout)
usage() { echo "usage: scripts/tests/run.sh [fast | volume <1|2>]" >&2; exit 2; }

if [ "$#" = 0 ]; then mode=all; else mode="$1"; fi
shard=""
case "$mode" in
  all) [ "$#" = 0 ] || usage ;;
  fast) [ "$#" = 1 ] || usage ;;
  volume)
    [ "$#" = 2 ] || usage
    shard="$2"
    case "$shard" in 1|2) ;; *) usage ;; esac ;;
  *) usage ;;
esac
if [ "$mode" != all ] && [ ! -f "$VOLUME_FILE" ]; then
  echo "scripts/tests: seed-volume-guard.test.ts missing"; exit 1
fi

# Run every file even after a failure (so one red file cannot hide another); exit non-zero if any failed.
rc=0
if [ "$mode" = volume ]; then
  out="../../test-results/junit-scripts-volume-$shard.xml"
  if [ "$shard" = 1 ]; then filter=(--test-name-pattern="$VOLUME_SHARD_RE"); else filter=(--test-skip-pattern="$VOLUME_SHARD_RE"); fi
  node --test "${REPORTERS[@]}" --test-reporter-destination="$out" "${filter[@]}" "$VOLUME_FILE" || rc=1
  n="$( { grep -o '<testcase' "$out" 2>/dev/null || true; } | wc -l | tr -d ' ')"
  if [ "$n" = 0 ]; then echo "scripts/tests: volume shard $shard ran 0 tests"; rc=1; fi
  exit "$rc"
fi

for t in ./*.test.sh; do bash "$t" || { echo "scripts/tests: $t FAILED"; rc=1; }; done
files=()
for f in ./*.test.ts; do
  if [ "$mode" = fast ] && [ "$f" = "$VOLUME_FILE" ]; then continue; fi
  files+=("$f")
done
node --test "${REPORTERS[@]}" --test-reporter-destination=../../test-results/junit-scripts.xml "${files[@]}" || rc=1
exit "$rc"
