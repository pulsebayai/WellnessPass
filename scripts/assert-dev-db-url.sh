#!/usr/bin/env bash
# Exits 3 unless $1 is a Postgres URL for the dev project or the local stack (03 AC-30, D-43; spec NFR -> Security).
# seed-volume.ts and volume-timing.test.sh open a psql connection (password in the URL) to whatever this accepts.
# Accepted, whole target anchored (single line, no whitespace, exactly one host, no query string or fragment):
#   postgres[ql]://postgres.<dev ref>:<pw>@aws-<n>-ap-south-1.pooler.supabase.com:5432/postgres   (session pooler)
#   postgres[ql]://postgres:<pw>@db.<dev ref>.supabase.co:5432/postgres                          (direct host)
#   postgres[ql]://[<user>[:<pw>]@](127.0.0.1|localhost):54322/postgres                           (local stack)
# The dev ref is hard-coded here on purpose: this guard has its own allow-list and never reads the API-URL guard's
# list, so a ref approved there later (e.g. staging) does not open a database connection here.
# Output (stdout + stderr together) is exactly "ok <ref>" ("ok local" for the local stack) or "refused".
# It never prints the URL, the host or the password.
set -uo pipefail
export LC_ALL=C

DEV_REF="ywubiirafqprhipoihak"
target="${1:-}"

refuse() { echo "refused"; exit 3; }

# One line, no whitespace or control characters, no fragment, no query string, no host list.
case "$target" in *[[:space:]]*|*[[:cntrl:]]*|*'?'*|*'#'*|*','*) refuse ;; esac

pw='[^@/?#,:]*'          # password: no '@', '/', '?', '#', ',' or ':' (encoded as %xx in a URL)
scheme='^postgres(ql)?://'

if [[ "$target" =~ ${scheme}postgres\.([a-z0-9]{20}):${pw}@aws-[0-9]+-ap-south-1\.pooler\.supabase\.com:5432/postgres$ ]]; then
  ref="${BASH_REMATCH[2]}"
elif [[ "$target" =~ ${scheme}postgres:${pw}@db\.([a-z0-9]{20})\.supabase\.co:5432/postgres$ ]]; then
  ref="${BASH_REMATCH[2]}"
elif [[ "$target" =~ ${scheme}([A-Za-z0-9_.-]+(:${pw})?@)?(127\.0\.0\.1|localhost):54322/postgres$ ]]; then
  echo "ok local"
  exit 0
else
  refuse
fi

[ "$ref" = "$DEV_REF" ] || refuse
echo "ok $ref"
exit 0
