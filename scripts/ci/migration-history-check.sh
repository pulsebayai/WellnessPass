#!/usr/bin/env bash
# maint nightly-green (sdlc/maint/nightly-green.md §6.6, owner decisions 7 and 8, 11 Dec 2026).
# Usage: bash scripts/ci/migration-history-check.sh <migration-list-output-file>
# Reads the table printed by `supabase migration list --remote` and checks that every version is on both sides.
# A cell is stripped of spaces, tabs and backticks (CLI 3.4.0 prints an empty cell as "` `"); "" means missing.
#   in sync                → "migration history in sync", exit 0
#   remote-only versions   → "DEV AHEAD OF MAIN: <v> …", exit 1
#   local-only / mismatch  → "MIGRATION HISTORY DRIFT …", exit 1
#   no data row            → "MIGRATION HISTORY DRIFT (no rows in CLI output)", exit 2
#   no arg / no file       → exit 2 (an empty or garbled answer is not proof of sync)
# Reads only the file: no network, no env.
set -uo pipefail
export LC_ALL=C

if [ "$#" -ne 1 ] || [ -z "${1:-}" ]; then
  echo "usage: migration-history-check.sh <migration-list-output-file>" >&2
  exit 2
fi
if [ ! -f "$1" ] || [ ! -r "$1" ]; then
  echo "migration-history-check: file not found: $1" >&2
  exit 2
fi

awk -F'|' '
  function clean(s) { gsub(/[ \t`\r]/, "", s); return s }
  function isver(s) { return s ~ /^[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]$/ }
  index($0, "|") > 0 && NF >= 2 {
    l = clean($1); r = clean($2)
    if (!isver(l) && !isver(r)) next
    rows++
    if (l == "" && isver(r)) { ahead = ahead " " r; next }
    if (r == "" && isver(l)) { localonly = localonly " " l; next }
    if (l != r) { mismatch = mismatch " " l "/" r }
  }
  END {
    if (rows == 0) {
      print "MIGRATION HISTORY DRIFT (no rows in CLI output)"
      exit 2
    }
    bad = 0
    if (ahead != "") { print "DEV AHEAD OF MAIN:" ahead; bad = 1 }
    if (localonly != "") { print "MIGRATION HISTORY DRIFT (local only, not applied on remote):" localonly; bad = 1 }
    if (mismatch != "") { print "MIGRATION HISTORY DRIFT (local/remote differ):" mismatch; bad = 1 }
    if (bad) exit 1
    print "migration history in sync"
    exit 0
  }
' "$1"
