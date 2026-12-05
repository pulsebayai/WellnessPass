#!/usr/bin/env bash
# 03 A16 (AC-30, D-43; spec NFR -> Security): scripts/assert-dev-db-url.sh <url> lets DEV_DB_URL through only for the
# dev session pooler, the dev direct host or the local stack, because seed-volume.ts and volume-timing.test.sh open a
# psql connection (with the password in the URL) to whatever it accepts.
# Contract (plan A16): exit 0 + prints only "ok <ref>"; exit 3 + prints only "refused"; never the URL or password.
# It hard-codes the dev ref itself and never sources or inherits assert-dev-ref.sh's SAFE_REFS (architect item 4).
# Test data: dev ref only; every other ref, host and password is fake. This test never prints a URL or password:
# each case is reported by label, and any guard output shown on failure is redacted first.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPTS="$(cd "$HERE/.." && pwd)"
SCRIPT="$SCRIPTS/assert-dev-db-url.sh"
DEV=ywubiirafqprhipoihak
OTHER=otherrefxxxxxxxxxxxx      # fake 20-char ref, not approved anywhere
SAFEONLY=saferefonlyxxxxxxxxx   # fake 20-char ref, added only to a temp copy of assert-dev-ref.sh SAFE_REFS
PW=fakeTestPw0001               # fake password; must never appear in any output
POOLER=aws-0-ap-south-1.pooler.supabase.com
fail=0

# Show at most the first line of guard output, with URL and password masked (failure diagnostics only).
redact() { # $1 text, $2 url
  local t="$1"
  [ -n "$2" ] && t="${t//"$2"/<url>}"
  t="${t//"$PW"/<pw>}"
  printf '%s' "${t%%$'\n'*}"
}

# $1 expected exit, $2 label, $3 url, [$4 script]
run() {
  local want="$1" label="$2" url="$3" script="${4:-$SCRIPT}" out got
  out="$(bash "$script" "$url" 2>&1)"; got=$?
  if [ "$got" != "$want" ]; then
    echo "FAIL (want $want got $got): $label -- $(redact "$out" "$url")"; fail=1; return
  fi
  # never prints the URL, the password or the host
  if [ -n "$url" ] && [[ "$out" == *"$url"* ]]; then echo "FAIL (printed the URL): $label"; fail=1; return; fi
  if [[ "$out" == *"$PW"* ]]; then echo "FAIL (printed the password): $label"; fail=1; return; fi
  if [[ "$out" == *"supabase.co"* || "$out" == *"evil.test"* || "$out" == *"127.0.0.1"* ]]; then
    echo "FAIL (printed a host): $label"; fail=1; return
  fi
  # prints only "ok <ref>" or "refused"
  if [ "$want" = 0 ] && ! [[ "$out" =~ ^ok\ [a-z0-9]+$ ]]; then
    echo "FAIL (accepted, output is not exactly 'ok <ref>'): $label"; fail=1; return
  fi
  if [ "$want" = 3 ] && [ "$out" != "refused" ]; then
    echo "FAIL (refused, output is not exactly 'refused'): $label"; fail=1; return
  fi
  echo "ok   (exit $got): $label"
}

# $1 label, $2 url, $3 exact expected output
run_ok_exact() {
  local out got
  out="$(bash "$SCRIPT" "$2" 2>&1)"; got=$?
  if [ "$got" != 0 ] || [ "$out" != "$3" ]; then
    echo "FAIL (want exit 0 and '$3', got $got): $1 -- $(redact "$out" "$2")"; fail=1
  else
    echo "ok   (prints '$3'): $1"
  fi
}

echo "== accepts dev pooler / dev direct / local"
run 0 "dev session pooler (postgresql)" "postgresql://postgres.$DEV:$PW@$POOLER:5432/postgres"
run 0 "dev session pooler (postgres)"   "postgres://postgres.$DEV:$PW@$POOLER:5432/postgres"
run 0 "dev direct host (postgresql)"    "postgresql://postgres:$PW@db.$DEV.supabase.co:5432/postgres"
run 0 "dev direct host (postgres)"      "postgres://postgres:$PW@db.$DEV.supabase.co:5432/postgres"
run 0 "local 127.0.0.1:54322"           "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
run 0 "local localhost:54322"           "postgresql://postgres:postgres@localhost:54322/postgres"
run_ok_exact "dev pooler prints the dev ref" "postgresql://postgres.$DEV:$PW@$POOLER:5432/postgres" "ok $DEV"
run_ok_exact "dev direct prints the dev ref" "postgresql://postgres:$PW@db.$DEV.supabase.co:5432/postgres" "ok $DEV"

echo "== exit 3: other ref"
run 3 "other ref, pooler"              "postgresql://postgres.$OTHER:$PW@$POOLER:5432/postgres"
run 3 "other ref, direct"              "postgresql://postgres:$PW@db.$OTHER.supabase.co:5432/postgres"
run 3 "other ref, dev ref as password" "postgresql://postgres.$OTHER:$DEV@$POOLER:5432/postgres"
run 3 "pooler user without a ref"      "postgresql://postgres:$PW@$POOLER:5432/postgres"
run 3 "empty"                          ""
run 3 "bare dev ref (not a DB URL)"    "$DEV"
run 3 "https API URL (not a DB URL)"   "https://$DEV.supabase.co"
run 3 "other scheme"                   "mysql://postgres:$PW@db.$DEV.supabase.co:5432/postgres"

echo "== exit 3: look-alike host"
run 3 "pooler host + suffix"           "postgresql://postgres.$DEV:$PW@$POOLER.evil.test:5432/postgres"
run 3 "direct host + suffix"           "postgresql://postgres:$PW@db.$DEV.supabase.co.evil.test:5432/postgres"
run 3 "direct host, other TLD"         "postgresql://postgres:$PW@db.$DEV.supabase.com:5432/postgres"
run 3 "pooler domain, other TLD"       "postgresql://postgres.$DEV:$PW@aws-0-ap-south-1.pooler.supabase.co:5432/postgres"
run 3 "pooler prefix on another host"  "postgresql://postgres.$DEV:$PW@pooler.supabase.com.evil.test:5432/postgres"
run 3 "direct host without db. prefix" "postgresql://postgres:$PW@$DEV.supabase.co:5432/postgres"
run 3 "dev host in userinfo"           "postgresql://db.$DEV.supabase.co:$PW@evil.test:5432/postgres"
run 3 "local look-alike 127.0.0.1.*"   "postgresql://postgres:postgres@127.0.0.1.evil.test:54322/postgres"
run 3 "local look-alike localhost.*"   "postgresql://postgres:postgres@localhost.evil.test:54322/postgres"

echo "== exit 3: two hosts"
run 3 "libpq multi-host list"          "postgresql://postgres:$PW@db.$DEV.supabase.co:5432,evil.test:5432/postgres"
run 3 "second @ (host smuggled)"       "postgresql://postgres:$PW@db.$DEV.supabase.co:5432@evil.test:5432/postgres"
run 3 "local then remote"              "postgresql://postgres:postgres@127.0.0.1:54322,evil.test:5432/postgres"
run 3 "multi-line target"              "postgresql://postgres:$PW@db.$DEV.supabase.co:5432/postgres
postgresql://postgres:$PW@evil.test:5432/postgres"

echo "== exit 3: query string"
run 3 "host= in query string"          "postgresql://postgres:$PW@db.$DEV.supabase.co:5432/postgres?host=evil.test"
run 3 "sslmode in query string"        "postgresql://postgres.$DEV:$PW@$POOLER:5432/postgres?sslmode=require"
run 3 "local + hostaddr= query"        "postgresql://postgres:postgres@127.0.0.1:54322/postgres?hostaddr=192.0.2.1"
run 3 "empty query string"             "postgresql://postgres:$PW@db.$DEV.supabase.co:5432/postgres?"

echo "== exit 3: other port"
run 3 "pooler transaction port 6543"   "postgresql://postgres.$DEV:$PW@$POOLER:6543/postgres"
run 3 "direct port 6543"               "postgresql://postgres:$PW@db.$DEV.supabase.co:6543/postgres"
run 3 "direct, no port"                "postgresql://postgres:$PW@db.$DEV.supabase.co/postgres"
run 3 "local API port 54321"           "postgresql://postgres:postgres@127.0.0.1:54321/postgres"
run 3 "local port 5432"                "postgresql://postgres:postgres@localhost:5432/postgres"

echo "== exit 3: other db"
run 3 "pooler, other db"               "postgresql://postgres.$DEV:$PW@$POOLER:5432/template1"
run 3 "direct, other db"               "postgresql://postgres:$PW@db.$DEV.supabase.co:5432/postgres2"
run 3 "direct, no db"                  "postgresql://postgres:$PW@db.$DEV.supabase.co:5432"
run 3 "local, other db"                "postgresql://postgres:postgres@127.0.0.1:54322/other"

echo "== SAFE_REFS-only ref refused (architect item 4)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
if cp "$SCRIPT" "$TMP/assert-dev-db-url.sh" && cp "$SCRIPTS/assert-dev-ref.sh" "$TMP/assert-dev-ref.sh"; then
  # The temp copy of assert-dev-ref.sh approves an extra (fake) ref, as a future staging ref would.
  sed -i "s/^SAFE_REFS=\"\(.*\)\"$/SAFE_REFS=\"\1 $SAFEONLY\"/" "$TMP/assert-dev-ref.sh"
  if bash "$TMP/assert-dev-ref.sh" "https://$SAFEONLY.supabase.co" >/dev/null 2>&1; then
    echo "ok   (setup): temp assert-dev-ref.sh approves the SAFE_REFS-only ref"
    export SAFE_REFS="$DEV $SAFEONLY"
    run 3 "SAFE_REFS-only ref, pooler (SAFE_REFS exported)" \
      "postgresql://postgres.$SAFEONLY:$PW@$POOLER:5432/postgres" "$TMP/assert-dev-db-url.sh"
    run 3 "SAFE_REFS-only ref, direct (SAFE_REFS exported)" \
      "postgresql://postgres:$PW@db.$SAFEONLY.supabase.co:5432/postgres" "$TMP/assert-dev-db-url.sh"
    unset SAFE_REFS
  else
    echo "FAIL (setup): could not add the test ref to the temp assert-dev-ref.sh SAFE_REFS"; fail=1
  fi
else
  echo "FAIL (setup): could not copy both guards to a temp dir"; fail=1
fi

echo "== static: hard-codes the dev ref, no SAFE_REFS, does not source assert-dev-ref.sh"
if [ -f "$SCRIPT" ]; then
  code="$(grep -v '^[[:space:]]*#' "$SCRIPT")"   # comment lines may mention them; code may not
  if grep -q "$DEV" <<<"$code"; then echo "ok   (static): names $DEV"; else echo "FAIL (static): does not name $DEV"; fail=1; fi
  if grep -q 'SAFE_REFS' <<<"$code"; then echo "FAIL (static): reads SAFE_REFS"; fail=1; else echo "ok   (static): no SAFE_REFS"; fi
  if grep -q 'assert-dev-ref' <<<"$code"; then echo "FAIL (static): references assert-dev-ref.sh"; fail=1; else echo "ok   (static): does not source or call assert-dev-ref.sh"; fi
else
  echo "FAIL (static): $SCRIPT: No such file or directory"; fail=1
fi

[ "$fail" = 0 ] && echo "assert-dev-db-url: all cases pass" || { echo "assert-dev-db-url: FAILURES"; exit 1; }
