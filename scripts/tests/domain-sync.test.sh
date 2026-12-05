#!/usr/bin/env bash
# The Edge Function copy of the domain rules must match packages/domain (no drift).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
for f in phone.ts pin.ts slug.ts credits.ts members.ts; do
  diff -q "$root/packages/domain/src/$f" "$root/supabase/functions/_shared/$f" >/dev/null \
    || { echo "domain-sync: $f differs (run scripts/sync-domain.sh)"; exit 1; }
done
echo "domain-sync: in sync"
