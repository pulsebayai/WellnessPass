#!/usr/bin/env bash
# maint nightly-green (sdlc/maint/nightly-green.md §6.1 E): nightly "dev growth" report, counts only, not a gate.
# Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Target guard first: scripts/assert-dev-ref.sh refuses any target
# outside its allow-list (exit 3) before any network call, so the service key only ever reaches local or dev.
# Prints counts only (no ids, names, phones or keys): centers total/active/inactive, throwaway e2e-tmp-* centers,
# memberships at the fixture center e2e-center. Uses PostgREST HEAD requests with `Prefer: count=exact`; the key is
# passed to curl through a config on stdin, never on the command line. A failed request prints "unavailable" and the
# report still exits 0 (report only); a refused target or a missing key exits non-zero.
set -euo pipefail
export LC_ALL=C
HERE="$(cd "$(dirname "$0")" && pwd)"
bash "$HERE/../assert-dev-ref.sh" "${SUPABASE_URL:-}"

if [ -z "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
  echo "dev-growth-report: SUPABASE_SERVICE_ROLE_KEY is not set" >&2
  exit 2
fi
case "$SUPABASE_SERVICE_ROLE_KEY" in
  *'"'*|*'\'*|*$'\n'*|*$'\r'*) echo "dev-growth-report: unexpected characters in the service key" >&2; exit 2 ;;
esac
BASE="${SUPABASE_URL%/}/rest/v1"

curl_cfg() {
  printf 'header = "apikey: %s"\n' "$SUPABASE_SERVICE_ROLE_KEY"
  printf 'header = "Authorization: Bearer %s"\n' "$SUPABASE_SERVICE_ROLE_KEY"
}

# count <path?query> → prints the exact row count, or "unavailable"
count() {
  local headers total
  headers="$(curl_cfg | curl -sS -g --max-time 20 -I -K - -H 'Prefer: count=exact' "$BASE/$1" 2>/dev/null)" || {
    echo unavailable; return 0; }
  if ! grep -Eq '^HTTP/[0-9.]+ 2[0-9][0-9]' <<<"$headers"; then echo unavailable; return 0; fi
  total="$(tr -d '\r' <<<"$headers" | awk 'tolower($1) == "content-range:" { n = split($2, p, "/"); print p[n] }' | tail -n 1)"
  if [[ "$total" =~ ^[0-9]+$ ]]; then echo "$total"; else echo unavailable; fi
}

# The fixture center's id (a UUID, never printed) for the membership count.
e2e_center_id() {
  local body
  body="$(curl_cfg | curl -sS -g --max-time 20 -K - "$BASE/centers?select=id&slug=eq.e2e-center" 2>/dev/null)" || return 0
  grep -Eo '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' <<<"$body" | head -n 1
}

total="$(count 'centers?select=id')"
active="$(count 'centers?select=id&is_active=eq.true')"
inactive="$(count 'centers?select=id&is_active=eq.false')"
tmp="$(count 'centers?select=id&slug=like.e2e-tmp-*')"
tmp_active="$(count 'centers?select=id&slug=like.e2e-tmp-*&is_active=eq.true')"
cid="$(e2e_center_id || true)"
if [ -n "$cid" ]; then members="$(count "center_memberships?select=id&center_id=eq.$cid")"; else members=unavailable; fi

echo "dev growth report ($(date -u +%F))"
echo "centers: total $total, active $active, inactive $inactive"
echo "e2e-tmp-* centers: $tmp (active $tmp_active)"
echo "memberships at e2e-center: $members"
