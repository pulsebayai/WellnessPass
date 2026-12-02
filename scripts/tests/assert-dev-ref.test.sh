#!/usr/bin/env bash
# 02 step 33 follow-up, verifier F3: scripts/assert-dev-ref.sh accepts only the local stack or an approved
# non-production ref, and never a look-alike host (suffix, userinfo, other TLD), because seed-fixtures.ts and
# bootstrap-platform-admin.ts send the service-role key to whatever host it accepts.
# Contract (assert-dev-ref.sh header): exit 0 = allowed, exit 3 = refused. Test data: dev ref only, no real hosts.
set -uo pipefail
SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/assert-dev-ref.sh"
DEV=ywubiirafqprhipoihak
PROD=rryzbijeosprdxpscxsx
fail=0
run() { # $1 expected exit, $2 target
  bash "$SCRIPT" "$2" >/dev/null 2>&1; local got=$?
  if [ "$got" != "$1" ]; then echo "FAIL (want $1 got $got): '$2'"; fail=1; else echo "ok   (exit $got): '$2'"; fi
}
# allowed
run 0 "https://$DEV.supabase.co"
run 0 "https://$DEV.supabase.co/"
run 0 "http://127.0.0.1:54321"
run 0 "http://127.0.0.1:54321/"
run 0 "http://localhost:54321"
run 0 "http://localhost:54321/"
run 0 "$DEV"   # bare project ref (documented in the script header)
# refused: production / unknown
run 3 "https://$PROD.supabase.co"
run 3 "$PROD"
run 3 ""
# refused: look-alike hosts (F3)
run 3 "https://$DEV.supabase.co.evil.com"
run 3 "https://$DEV.supabase.co.evil.com/"
run 3 "https://$DEV.supabase.com"
run 3 "https://$DEV.supabase.co@$PROD.supabase.co"
run 3 "https://$DEV.supabase.co:443@evil.com"
run 3 "http://127.0.0.1:1@x.supabase.co"
run 3 "http://127.0.0.1:54321@x.supabase.co"
run 3 "http://localhost:1@x.supabase.co"
run 3 "http://127.0.0.1.evil.com:54321"
run 3 "http://localhost.evil.com:54321"
run 3 "http://$DEV.supabase.co"   # hosted targets are https only
# refused: uppercase variants (fail closed)
run 3 "HTTPS://$(printf '%s' "$DEV" | tr a-z A-Z).SUPABASE.CO.EVIL.COM"
run 3 "https://$DEV.SUPABASE.CO.evil.com"
run 3 "HTTP://127.0.0.1:1@X.SUPABASE.CO"
run 3 "https://$(printf '%s' "$DEV" | tr a-z A-Z).supabase.co"
# refused: multi-line target
run 3 "https://$DEV.supabase.co
https://evil.com"
[ "$fail" = 0 ] && echo "assert-dev-ref: all cases pass" || { echo "assert-dev-ref: FAILURES"; exit 1; }
