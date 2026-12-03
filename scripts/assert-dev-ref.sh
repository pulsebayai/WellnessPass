#!/usr/bin/env bash
# Exits 3 unless $1 (a Supabase URL or project ref) is local or an approved non-production ref.
# The whole target must match (single line, case-sensitive): local http://127.0.0.1:<port>[/] or
# http://localhost:<port>[/]; hosted https://<20-char ref>.supabase.co[/] or the bare ref. Anything else is refused,
# so look-alike hosts (suffixes, userinfo, other TLDs) never receive the service-role key (verifier F3).
set -euo pipefail
export LC_ALL=C
target="${1:-}"
# Hard-coded on purpose: never derived from the target (review S5). Add the staging ref when it exists.
SAFE_REFS="ywubiirafqprhipoihak"
refuse() { echo "refusing to seed: $1 is not an approved non-production project" >&2; exit 3; }
case "$target" in *$'\n'*|*$'\r'*) refuse "a multi-line target" ;; esac
[[ "$target" =~ ^http://(127\.0\.0\.1|localhost):[0-9]+/?$ ]] && exit 0
if [[ "$target" =~ ^https://([a-z0-9]{20})\.supabase\.co/?$ ]]; then
  ref="${BASH_REMATCH[1]}"
elif [[ "$target" =~ ^[a-z0-9]{20}$ ]]; then
  ref="$target"
else
  refuse "the target"
fi
for r in $SAFE_REFS; do [ "$r" = "$ref" ] && exit 0; done
refuse "$ref"
