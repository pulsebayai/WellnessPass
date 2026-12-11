#!/usr/bin/env bash
# maint nightly-green T1 (a) (sdlc/maint/nightly-green.md §6.6, §13 decisions 7 and 8; owner 11 Dec 2026).
# scripts/ci/migration-history-check.sh <file> — the migration-history half of nightly check (a), replacing the inline
# awk in regression.yml that printed "migration history in sync" for R14 (run 47737156518) although two versions were
# remote-only: supabase CLI 3.4.0 prints an empty cell as `` ` ` `` (a backtick pair around a space), never "".
# Fixtures: scripts/tests/__fixtures__/migration-history/*.txt, copied in shape from the R14 job log (`migration list
# --remote` stdout as tee'd into test-results/migrations.txt) plus the older plain shape (empty / whitespace cells).
# Contract pinned here:
#   - A data row is a line with `|` whose Local or Remote cell, once spaces, tabs and backticks are stripped, is a
#     14-digit version; a cell that strips to "" is missing. Header, separator and non-table lines are ignored.
#   - Every data row has the same version in both cells → stdout `migration history in sync`, exit 0.
#   - Remote-only versions (missing Local) → stdout line exactly `DEV AHEAD OF MAIN: <v> <v> …` (file order, one
#     space between), exit 1, never "in sync".
#   - Local-only versions (missing Remote) → a stdout line starting `MIGRATION HISTORY DRIFT` that names each such
#     version, exit 1, no `DEV AHEAD OF MAIN` line unless a remote-only row exists too.
#   - Both cells set but different → a `MIGRATION HISTORY DRIFT` line, exit 1.
#   - No argument, a missing file, or no data row at all → exit 2, never "in sync" (fail closed: an empty or garbled
#     CLI answer is not proof of sync).
#   - Reads only the file; no network, no env.
# Red at the test commit: the script does not exist → every case fails with "script missing".
set -uo pipefail
export LC_ALL=C
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SCRIPT="$ROOT/scripts/ci/migration-history-check.sh"
FIX="$HERE/__fixtures__/migration-history"
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
OUT=''; RC=0
run() { # args… → OUT (stdout+stderr), RC
  if [ ! -f "$SCRIPT" ]; then OUT='script missing'; RC=127; return; fi
  OUT="$(bash "$SCRIPT" "$@" 2>&1)"; RC=$?
}
has_line() { grep -Fxq -- "$1" <<<"$OUT"; }
has_re()   { grep -Eq -- "$1" <<<"$OUT"; }
check() { # label, command…
  local label="$1"; shift
  if [ ! -f "$SCRIPT" ]; then bad "$label (script missing: scripts/ci/migration-history-check.sh)"; return; fi
  if "$@"; then ok "$label"; else bad "$label (exit $RC; output: $(head -c 300 <<<"$OUT" | tr '\n' '|'))"; fi
}

echo "# migration-history-check.sh: in sync (R14 shape, backtick cells, CLI notice line)"
run "$FIX/in-sync.txt"
check 'in-sync → exit 0' test "$RC" = 0
check 'in-sync → prints "migration history in sync"' has_line 'migration history in sync'
check 'in-sync → no DRIFT / DEV AHEAD line' bash -c '! grep -Eq "DRIFT|DEV AHEAD OF MAIN" <<<"$1"' _ "$OUT"

echo "# remote-only (R14 exactly: 20261206000001/2 applied on dev, not in main)"
run "$FIX/remote-only.txt"
check 'remote-only → exit 1' test "$RC" = 1
check 'remote-only → line "DEV AHEAD OF MAIN: 20261206000001 20261206000002"' \
  has_line 'DEV AHEAD OF MAIN: 20261206000001 20261206000002'
check 'remote-only → never "migration history in sync"' bash -c '! grep -Fq "migration history in sync" <<<"$1"' _ "$OUT"

echo "# local-only (a migration file not applied on the remote)"
run "$FIX/local-only.txt"
check 'local-only → exit 1' test "$RC" = 1
check 'local-only → a MIGRATION HISTORY DRIFT line naming 20261211000001' \
  has_re '^MIGRATION HISTORY DRIFT.*20261211000001'
check 'local-only → no DEV AHEAD OF MAIN line, never "in sync"' \
  bash -c '! grep -Eq "DEV AHEAD OF MAIN|migration history in sync" <<<"$1"' _ "$OUT"

echo "# empty-cells (plain shape: an empty Local cell and a whitespace-only Remote cell)"
run "$FIX/empty-cells.txt"
check 'empty-cells → exit 1' test "$RC" = 1
check 'empty-cells → line "DEV AHEAD OF MAIN: 20261206000001" (empty Local cell)' \
  has_line 'DEV AHEAD OF MAIN: 20261206000001'
check 'empty-cells → a MIGRATION HISTORY DRIFT line naming 20261206000002 (tab/space-only Remote cell)' \
  has_re '^MIGRATION HISTORY DRIFT.*20261206000002'
check 'empty-cells → never "migration history in sync"' bash -c '! grep -Fq "migration history in sync" <<<"$1"' _ "$OUT"

echo "# both cells set but different"
{
  printf '   Local            | Remote           | Time (UTC)            \n'
  printf '  ------------------|------------------|-----------------------\n'
  printf '   `20261130000001` | `20261130000001` | `2026-11-30 00:00:01` \n'
  printf '   `20261206000001` | `20261206000009` | `2026-12-06 00:00:01` \n'
} > "$TMP/mismatch.txt"
run "$TMP/mismatch.txt"
check 'mismatched versions in one row → exit 1 with a MIGRATION HISTORY DRIFT line' \
  bash -c '[ "$1" = 1 ] && grep -Eq "^MIGRATION HISTORY DRIFT" <<<"$2" && ! grep -Fq "migration history in sync" <<<"$2"' _ "$RC" "$OUT"

echo "# fail closed: no table, no file, no argument → exit 2"
{
  printf '\n  \n'
  printf '   Local            | Remote           | Time (UTC)            \n'
  printf '  ------------------|------------------|-----------------------\n'
  printf '\n'
} > "$TMP/header-only.txt"
: > "$TMP/empty.txt"
printf 'failed to connect to postgres: connection refused\n' > "$TMP/error.txt"
for f in header-only empty error; do
  run "$TMP/$f.txt"
  check "$f output (no data row) → exit 2, never \"in sync\"" \
    bash -c '[ "$1" = 2 ] && ! grep -Fq "migration history in sync" <<<"$2"' _ "$RC" "$OUT"
done
run "$TMP/does-not-exist.txt"
check 'missing file → exit 2, never "in sync"' \
  bash -c '[ "$1" = 2 ] && ! grep -Fq "migration history in sync" <<<"$2"' _ "$RC" "$OUT"
run
check 'no argument → exit 2, never "in sync"' \
  bash -c '[ "$1" = 2 ] && ! grep -Fq "migration history in sync" <<<"$2"' _ "$RC" "$OUT"

echo "# review-fix N-2: no data row also prints a drift line on STDOUT (so drift.txt and the tracking comment name it)"
# Contract: for CLI output with no data row (header only, empty, an error line) the script prints, on stdout, a line
# exactly `MIGRATION HISTORY DRIFT (no rows in CLI output)` and still exits 2 (never "in sync").
for f in header-only empty error; do
  if [ ! -f "$SCRIPT" ]; then bad "N-2 $f: script missing"; continue; fi
  SOUT="$(bash "$SCRIPT" "$TMP/$f.txt" 2>/dev/null)"; SRC=$?
  OUT="stdout: $SOUT"; RC=$SRC
  check "N-2 $f output → exit 2 and stdout line \"MIGRATION HISTORY DRIFT (no rows in CLI output)\"" \
    bash -c '[ "$1" = 2 ] && grep -Fxq "MIGRATION HISTORY DRIFT (no rows in CLI output)" <<<"$2" && ! grep -Fq "migration history in sync" <<<"$2"' _ "$SRC" "$SOUT"
done

echo "# the old awk is not a valid check (documents the R14 defect; green on arrival)"
OLD_AWK='NR>2 && NF>=2 { l=$1; r=$2; gsub(/ /,"",l); gsub(/ /,"",r); if (l=="" || r=="") bad=1 } END { exit bad }'
if awk -F'|' "$OLD_AWK" "$FIX/remote-only.txt"; then ok 'the replaced inline awk wrongly passes the R14 table (why the script exists)'; else bad 'the R14 fixture no longer reproduces the awk defect'; fi

if [ "$fail" = 0 ]; then echo "migration-history-check: all cases pass"; else echo "migration-history-check: FAILURES"; fi
exit "$fail"
