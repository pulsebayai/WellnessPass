#!/usr/bin/env bash
# The Edge Function copy of the domain rules must match packages/domain (no drift).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
for f in phone.ts pin.ts slug.ts credits.ts members.ts checkin.ts queue.ts; do
  diff -q "$root/packages/domain/src/$f" "$root/supabase/functions/_shared/$f" >/dev/null \
    || { echo "domain-sync: $f differs (run scripts/sync-domain.sh)"; exit 1; }
done
# 04 (P-3, approved change #33): checkin.ts is copied verbatim into Deno, so it must not import anything
# (no import line, no re-export from another module).
f="$root/packages/domain/src/checkin.ts"
[ -f "$f" ] || { echo "domain-sync: checkin.ts missing"; exit 1; }
if grep -Eq '^[[:space:]]*(import[[:space:](\{*"'"'"']|export[[:space:]].*[[:space:]]from[[:space:]]*["'"'"'])' "$f"; then
  echo "domain-sync: checkin.ts has an import line (must be import-free, P-3)"; exit 1
fi
if grep -Eq '(^|[^A-Za-z0-9_$.])(import|require)[[:space:]]*\(' "$f"; then
  echo "domain-sync: checkin.ts has a dynamic import/require (must be import-free, P-3)"; exit 1
fi
# 05 (A3, approved change #16): queue.ts is copied verbatim into Deno (queue-action imports validateQueueRequest
# from _shared/queue.ts), so it must not import anything either (same rules as checkin.ts above).
f="$root/packages/domain/src/queue.ts"
[ -f "$f" ] || { echo "domain-sync: queue.ts missing"; exit 1; }
if grep -Eq '^[[:space:]]*(import[[:space:](\{*"'"'"']|export[[:space:]].*[[:space:]]from[[:space:]]*["'"'"'])' "$f"; then
  echo "domain-sync: queue.ts has an import line (must be import-free, P-3)"; exit 1
fi
if grep -Eq '(^|[^A-Za-z0-9_$.])(import|require)[[:space:]]*\(' "$f"; then
  echo "domain-sync: queue.ts has a dynamic import/require (must be import-free, P-3)"; exit 1
fi
echo "domain-sync: in sync"
