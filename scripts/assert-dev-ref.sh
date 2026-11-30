#!/usr/bin/env bash
# Exits 3 unless $1 (a Supabase URL or project ref) is local or an approved non-production ref.
set -euo pipefail
target="${1:-}"
SAFE_REFS="${WP_NONPROD_REFS:-ywubiirafqprhipoihak}"
case "$target" in
  http://127.0.0.1:*|http://localhost:*) exit 0 ;;
esac
ref=$(printf '%s' "$target" | sed -E 's#^https?://([a-z0-9]+)\.supabase\.co.*#\1#')
for r in $SAFE_REFS; do [ "$r" = "$ref" ] && exit 0; done
echo "refusing to seed: $ref is not an approved non-production project" >&2
exit 3
