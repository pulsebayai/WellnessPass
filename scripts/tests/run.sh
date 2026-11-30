#!/usr/bin/env bash
# Runs shell-level and node:test tests (tester-owned) under scripts/tests
set -euo pipefail
cd "$(dirname "$0")"
shopt -s nullglob
for t in ./*.test.sh; do bash "$t"; done
node --test --test-reporter=spec --test-reporter=junit --test-reporter-destination=stdout --test-reporter-destination=../../test-results/junit-scripts.xml ./*.test.ts
