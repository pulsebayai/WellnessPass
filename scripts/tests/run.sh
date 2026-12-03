#!/usr/bin/env bash
# Runs shell-level and node:test tests (tester-owned) under scripts/tests
set -euo pipefail
cd "$(dirname "$0")"
shopt -s nullglob
# Run every file even after a failure (so one red file cannot hide another); exit non-zero if any failed.
rc=0
for t in ./*.test.sh; do bash "$t" || { echo "scripts/tests: $t FAILED"; rc=1; }; done
node --test --test-reporter=spec --test-reporter=junit --test-reporter-destination=stdout --test-reporter-destination=../../test-results/junit-scripts.xml ./*.test.ts || rc=1
exit "$rc"
