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

# ---- maint pre-staging S1 (plan §2.3; roadmap "staging gets its own allow-list, not SAFE_REFS", D-31) --------------
# Contract: `assert-dev-ref.sh <target>` = local or SAFE_REFS (dev) only, unchanged; `assert-dev-ref.sh --fixtures
# <target>` = local, SAFE_REFS or STAGING_REFS (used only by seed-fixtures.ts); any other flag, a missing target or
# more than 2 args → exit 3. STAGING_REFS="" sits on its own line; the SAFE_REFS line keeps its exact form.
# Temp-copy mechanism: a copy of the script in a mktemp dir whose STAGING_REFS line is sed-replaced with a fake
# 20-char ref (as assert-dev-db-url.test.sh does for SAFE_REFS). Test data: dev ref, a prod-like ref, a fake ref.
FAKE_STAGING=stagingfaketestref01
runf() { # $1 expected exit, $2 script, rest = args
  local want="$1" script="$2"; shift 2
  bash "$script" "$@" >/dev/null 2>&1; local got=$?
  local shown; shown="$(printf "'%s' " "$@")"
  if [ "$got" != "$want" ]; then echo "FAIL (want $want got $got): $shown"; fail=1; else echo "ok   (exit $got): $shown"; fi
}

echo "== S1 (i) --fixtures gives the same answer as no flag for every existing target"
for t in "https://$DEV.supabase.co" "https://$DEV.supabase.co/" "http://127.0.0.1:54321" "http://127.0.0.1:54321/" \
         "http://localhost:54321" "http://localhost:54321/" "$DEV"; do
  runf 0 "$SCRIPT" --fixtures "$t"
done
for t in "https://$PROD.supabase.co" "$PROD" "" \
         "https://$DEV.supabase.co.evil.com" "https://$DEV.supabase.co.evil.com/" "https://$DEV.supabase.com" \
         "https://$DEV.supabase.co@$PROD.supabase.co" "https://$DEV.supabase.co:443@evil.com" \
         "http://127.0.0.1:1@x.supabase.co" "http://127.0.0.1:54321@x.supabase.co" "http://localhost:1@x.supabase.co" \
         "http://127.0.0.1.evil.com:54321" "http://localhost.evil.com:54321" "http://$DEV.supabase.co" \
         "HTTPS://$(printf '%s' "$DEV" | tr a-z A-Z).SUPABASE.CO.EVIL.COM" "https://$DEV.SUPABASE.CO.evil.com" \
         "HTTP://127.0.0.1:1@X.SUPABASE.CO" "https://$(printf '%s' "$DEV" | tr a-z A-Z).supabase.co" \
         "https://$DEV.supabase.co
https://evil.com"; do
  runf 3 "$SCRIPT" --fixtures "$t"
done

echo "== S1 (ii) a STAGING_REFS ref (temp copy) is allowed only with --fixtures"
S1TMP="$(mktemp -d)"
trap 'rm -rf "$S1TMP"' EXIT
S1COPY="$S1TMP/assert-dev-ref.sh"
cp "$SCRIPT" "$S1COPY"
sed -i "s/^STAGING_REFS=\"[a-z0-9]*\"$/STAGING_REFS=\"$FAKE_STAGING\"/" "$S1COPY"
if grep -qx "STAGING_REFS=\"$FAKE_STAGING\"" "$S1COPY"; then
  echo "ok   (setup): temp copy has STAGING_REFS=\"$FAKE_STAGING\""
  runf 0 "$S1COPY" --fixtures "https://$FAKE_STAGING.supabase.co"
  runf 0 "$S1COPY" --fixtures "https://$FAKE_STAGING.supabase.co/"
  runf 0 "$S1COPY" --fixtures "$FAKE_STAGING"
  runf 3 "$S1COPY" "https://$FAKE_STAGING.supabase.co"
  runf 3 "$S1COPY" "https://$FAKE_STAGING.supabase.co/"
  runf 3 "$S1COPY" "$FAKE_STAGING"
  runf 3 "$S1COPY" --fixtures "https://$FAKE_STAGING.supabase.co.evil.com"
  runf 3 "$S1COPY" --fixtures "https://$FAKE_STAGING.supabase.co@evil.com"
  runf 3 "$S1COPY" --fixtures "https://$FAKE_STAGING.supabase.co:443@evil.com"
  runf 3 "$S1COPY" --fixtures "http://$FAKE_STAGING.supabase.co"
  runf 3 "$S1COPY" --fixtures "https://$PROD.supabase.co"
  runf 0 "$S1COPY" --fixtures "https://$DEV.supabase.co"
  runf 0 "$S1COPY" "https://$DEV.supabase.co"
else
  echo "FAIL (setup): no STAGING_REFS=\"<ref or empty>\" line to set in a temp copy of assert-dev-ref.sh"; fail=1
fi

echo "== S1 (iii) argument shape fails closed"
runf 3 "$SCRIPT" --fixtures
runf 3 "$SCRIPT" --fixtures ""
runf 3 "$SCRIPT" --bogus "https://$DEV.supabase.co"
runf 3 "$SCRIPT" --fixtures "https://$DEV.supabase.co" extra
runf 3 "$SCRIPT" "https://$DEV.supabase.co" extra extra
runf 3 "$SCRIPT" "https://$DEV.supabase.co" "https://$DEV.supabase.co"
runf 3 "$SCRIPT" --fixtures --fixtures "https://$DEV.supabase.co"

echo "== S1 (iv) structure of the real script"
n_safe="$(grep -cx 'SAFE_REFS="ywubiirafqprhipoihak"' "$SCRIPT" || true)"
n_safe_any="$(grep -Ec '^[[:space:]]*SAFE_REFS=' "$SCRIPT" || true)"
if [ "$n_safe" = 1 ] && [ "$n_safe_any" = 1 ]; then echo "ok   (static): one SAFE_REFS=\"$DEV\" line"
else echo "FAIL (static): want exactly one SAFE_REFS=\"$DEV\" line (exact=$n_safe, any=$n_safe_any)"; fail=1; fi
staging_lines="$(grep -E '^[[:space:]]*STAGING_REFS=' "$SCRIPT" || true)"
if [ "$(printf '%s' "$staging_lines" | grep -c .)" = 1 ] \
   && [[ "$staging_lines" =~ ^STAGING_REFS=\"([a-z0-9]{20})?\"$ ]] \
   && [ "${BASH_REMATCH[1]}" != "$DEV" ]; then
  echo "ok   (static): one STAGING_REFS line, empty or one non-dev 20-char ref"
else
  echo "FAIL (static): want exactly one STAGING_REFS=\"\" or STAGING_REFS=\"<20-char non-dev ref>\" line (found: ${staging_lines:-none})"; fail=1
fi
safe_line="$(grep -n '^SAFE_REFS=' "$SCRIPT" | cut -d: -f1)"; stg_line="$(grep -n '^STAGING_REFS=' "$SCRIPT" | cut -d: -f1)"
if [ -n "$safe_line" ] && [ -n "$stg_line" ] && [ "$stg_line" = "$((safe_line + 1))" ]; then
  echo "ok   (static): STAGING_REFS directly below SAFE_REFS"
else
  echo "FAIL (static): STAGING_REFS line not directly below SAFE_REFS (SAFE_REFS l.${safe_line:-?}, STAGING_REFS l.${stg_line:-?})"; fail=1
fi

[ "$fail" = 0 ] && echo "assert-dev-ref S1: all cases pass" || { echo "assert-dev-ref S1: FAILURES"; exit 1; }
