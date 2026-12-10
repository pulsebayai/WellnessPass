#!/usr/bin/env bash
# Copies dependency-free domain rules into the Edge Functions tree (Deno can't import the pnpm package).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
for f in phone.ts pin.ts slug.ts credits.ts members.ts checkin.ts queue.ts; do cp "$root/packages/domain/src/$f" "$root/supabase/functions/_shared/$f"; done
