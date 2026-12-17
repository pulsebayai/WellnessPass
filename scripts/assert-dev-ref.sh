#!/usr/bin/env bash
# Usage: assert-dev-ref.sh [--fixtures] <target>
# Exits 3 unless <target> (a Supabase URL or project ref) is local or an approved non-production ref.
# Without a flag: local or SAFE_REFS (dev) only. With `--fixtures` (literal first argument; only seed-fixtures.ts
# may pass it): local, SAFE_REFS or STAGING_REFS (maint pre-staging, D-31). Any other flag, a missing target or more
# than 2 arguments → exit 3.
# The whole target must match (single line, case-sensitive): local http://127.0.0.1:<port>[/] or
# http://localhost:<port>[/]; hosted https://<20-char ref>.supabase.co[/] or the bare ref. Anything else is refused,
# so look-alike hosts (suffixes, userinfo, other TLDs) never receive the service-role key (verifier F3).
set -euo pipefail
export LC_ALL=C
# Hard-coded on purpose: never derived from the target or the environment (review S5).
SAFE_REFS="ywubiirafqprhipoihak"
STAGING_REFS="kecrjqoafhwtnucyjzdq"
refuse() { echo "refusing to seed: $1 is not an approved non-production project" >&2; exit 3; }
allowed="$SAFE_REFS"
if [ "${1:-}" = "--fixtures" ]; then
  [ "$#" -eq 2 ] || refuse "the argument list"
  allowed="$SAFE_REFS $STAGING_REFS"
  target="$2"
else
  [ "$#" -le 1 ] || refuse "the argument list"
  case "${1:-}" in --*) refuse "the argument list" ;; esac
  target="${1:-}"
fi
case "$target" in *$'\n'*|*$'\r'*) refuse "a multi-line target" ;; esac
[[ "$target" =~ ^http://(127\.0\.0\.1|localhost):[0-9]+/?$ ]] && exit 0
if [[ "$target" =~ ^https://([a-z0-9]{20})\.supabase\.co/?$ ]]; then
  ref="${BASH_REMATCH[1]}"
elif [[ "$target" =~ ^[a-z0-9]{20}$ ]]; then
  ref="$target"
else
  refuse "the target"
fi
for r in $allowed; do [ "$r" = "$ref" ] && exit 0; done
refuse "$ref"
