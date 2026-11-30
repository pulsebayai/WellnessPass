#!/usr/bin/env bash
# Runs shell-level tests (tester-owned) under scripts/tests/*.test.sh
set -euo pipefail
shopt -s nullglob
for t in "$(dirname "$0")"/*.test.sh; do bash "$t"; done
