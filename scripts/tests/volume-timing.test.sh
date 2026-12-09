#!/usr/bin/env bash
# 03 A17 — volume timing check (AC-30, D-43; spec Performance + Test strategy → Volume; plan P-9 as ruled).
# Tester-owned (test path). Modes:
#   (no args) | --self-test   p95 maths and pass/fail verdicts on fixed samples; no connection, no env needed.
#                             This is what scripts/tests/run.sh runs on every PR.
#   --full                    the nightly regression.yml step (b) on dev:
#     0. DEV_DB_URL empty/unset → "NOT RUN: DEV_DB_URL secret missing (owner action)" (stdout + timing.txt) and a
#        `::warning::` line, exit 0 (owner ruling P-9: warn and pass). Nothing else ever exits 0 without a full pass.
#     1. Guards, before any psql or HTTP call: scripts/assert-dev-db-url.sh "$DEV_DB_URL", scripts/assert-dev-ref.sh
#        "$SUPABASE_URL", then the SUPABASE_URL ref must equal the DEV_DB_URL ref (local: both local). Else exit 3.
#     2. Counts first (≥ 50,000 vol ledger rows, ≥ 2,000 vol members, 2 active vol centers), so a short seed fails
#        (exit 1) before any sign-in.
#     3. 2 pin-login sign-ins (probe admin +91 90000 29990, member 0001 +91 90000 20000) for real session claims
#        (D-34: `session_id` must name a live auth session).
#     4. T1–T5: 3 warm-ups + 30 × `begin; set local role authenticated; request.jwt.claims; explain (analyze, format
#        json) …; rollback;` → p95 of "Execution Time" ≤ 50 ms (gate). HTTP round trips reported, not gated.
#     5. T6: 20 × console-admin `ledger.grant` (1 credit, member 1999, order `VOL-T6-<runId>-<n>`) → p95 ≤ 1.5 s,
#        with the function pinned to the DB region (D-43 amended 5 Dec): every call sends `x-region: ap-south-1` and
#        T6 fails (exit 1, a `T6 … region …` line) unless every reply's `x-sb-edge-region` header is ap-south-1.
#     5a. 04 A15 (AC-21, #29, I-3) T7: 30 × member_check_in as owner (psql step `T7`) for volume members 0002–0031
#        (+91 90000 20001…20030; never 0001, which T8 uses) at vol-a, each in one round trip
#        `begin; <t0 = clock_timestamp()>; select public.member_check_in(…); set constraints all immediate;
#        <t1 = clock_timestamp()>` then `rollback;`, so the deferred visits_complete check is inside the timed window
#        and nothing is kept. Stdout `t7|<code>|<ms>` per call; every call must be accepted (`ok`), p95 ≤ 50 ms.
#     5b. T8: psql step `T8menu` (vol-a active temperature id | shake id), then 20 × POST member-checkin as member 0001
#        (the existing sign-in) with `x-region: ap-south-1`; each reply must be 200 ok:true or 409
#        active_visit_exists from region ap-south-1; p95 ≤ 1.5 s.
#     5c. AC-2 reconciliation (psql step `reconcile`, read-only transaction, all of dev, after T8): per center
#        count(debit) = count(visits), every visit exactly one −1 debit at its membership; 0 mismatches.
#     6. Result lines in $TIMING_RESULTS_DIR/timing.txt (default <repo>/test-results/timing.txt). Any breach → exit 1.
# Env (--full): DEV_DB_URL, SUPABASE_URL, SUPABASE_ANON_KEY, FIXTURE_PIN. No service key is used.
# Never prints DEV_DB_URL (it holds the DB password), a PIN, a token, a phone or a name. psql output is never echoed
# except masked error text. Exit codes: 0 pass / NOT RUN · 1 fail (short seed, breach, call failed) · 2 usage/env ·
# 3 guard refusal.
set -uo pipefail
export LC_ALL=C

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPTS="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$SCRIPTS/.." && pwd)"

DB_P95_LIMIT_MS=50
GRANT_P95_LIMIT_MS=1500
WARMUPS=3
DB_RUNS=30
GRANT_RUNS=20
HTTP_RUNS=10
PINNED_REGION=ap-south-1   # D-43 amended: T6 runs console-admin in the DB region (production topology)
# 04 A15 (#29, AC-21): T7 member_check_in DB time and T8 member-checkin HTTP time (T9 dropped, R-4).
CHECKIN_DB_P95_LIMIT_MS=50
CHECKIN_HTTP_P95_LIMIT_MS=1500
CHECKIN_DB_RUNS=30
CHECKIN_HTTP_RUNS=20
# 05 A19 (#8, AC-25; spec NFR Performance, Test strategy §7): T10 staff_queue DB (3 warm-ups + DB_RUNS EXPLAIN over a
# 150-visit queue built and rolled back in the same transaction), T11 queue_advance_order DB, T12 queue-action HTTP
# (refusal path, pinned), T14 staff_queue HTTP read (the read half of "interval + 1 s"); medians reported, not gated.
QUEUE_DB_P95_LIMIT_MS=50
QUEUE_ACTION_HTTP_P95_LIMIT_MS=1500
QUEUE_READ_HTTP_P95_LIMIT_MS=1000
QUEUE_ADVANCE_DB_RUNS=30
QUEUE_ACTION_HTTP_RUNS=20
QUEUE_READ_HTTP_RUNS=20
T10_VISITS=150
T10_PREPARING=50
T10_COMPLETED=25
STALE_GRACE_MIN=20   # reconciliation part 5: 15-min job + 5 min grace after center-local midnight (D-54)
MIN_LEDGER_ROWS=50000
MIN_MEMBERS=2000
WANT_CENTERS=2

# ---------------------------------------------------------------------------------------------------------------
# Maths (shared by --self-test and --full, so a change here is caught by the self-test)

# Nearest-rank p95 of the numbers on stdin (one per line): the ceil(0.95·n)-th smallest. Exit 1 when there are none.
p95() {
  sort -g | awk 'NF { v[++n] = $1 } END { if (n == 0) exit 1; k = int((95 * n + 99) / 100); print v[k] }'
}

# Drops the first $WARMUPS values of stdin and prints the rest; exit 1 unless exactly $WARMUPS + $1 values came in.
drop_warmups() {
  awk -v w="$WARMUPS" -v want="$1" 'NF { v[++n] = $1 } END { if (n != w + want) exit 1; for (i = w + 1; i <= n; i++) print v[i] }'
}

# 05 A19: median of the numbers on stdin (one per line): the middle value, or the mean of the two middle values when
# the count is even. Reported only, never gated. Exit 1 when there are none.
median() {
  sort -g | awk 'NF { v[++n] = $1 } END { if (n == 0) exit 1; if (n % 2) print v[(n + 1) / 2]; else print (v[n / 2] + v[n / 2 + 1]) / 2 }'
}

# Exit 0 when value $1 ≤ limit $2 (both decimal numbers).
within() {
  awk -v v="$1" -v l="$2" 'BEGIN { exit !((v + 0) <= (l + 0)) }'
}

# Prints PASS or FAIL for value $1 against limit $2; exit status follows.
verdict() {
  if within "$1" "$2"; then echo PASS; return 0; fi
  echo FAIL
  return 1
}

# Prints the x-sb-edge-region of the last reply in curl -D header file $1 (header name case-insensitive, CR dropped,
# letters/digits/dashes only), or "none" when the header is missing or empty.
edge_region() {
  local r
  r="$({ tr -d '\r' < "$1"; } 2>/dev/null | awk 'tolower($0) ~ /^x-sb-edge-region:/ { v = $0; sub(/^[^:]*:[ \t]*/, "", v); last = v } END { print last }' | tr -cd 'A-Za-z0-9-')"
  echo "${r:-none}"
}

# Exit 0 when region $1 is the pinned region.
region_ok() {
  [ "$1" = "$PINNED_REGION" ]
}

# ---------------------------------------------------------------------------------------------------------------
# --self-test: fixed samples, no connection

self_test() {
  local fail=0 got
  eq() { # label, want, got
    if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want '$2' got '$3'"; fail=1; fi
  }

  echo "# no args → --self-test: p95 maths on fixed samples, no connection"
  eq 'p95 of 1..30 (shuffled) = 29th smallest' 29 "$(printf '%s\n' 17 3 30 1 22 9 14 28 5 26 11 19 2 24 7 29 13 21 4 16 27 8 25 10 20 6 23 12 18 15 | p95)"
  eq 'p95 of 1..20 = 19th smallest' 19 "$(seq 1 20 | p95)"
  eq 'p95 of 1..100 = 95' 95 "$(seq 1 100 | p95)"
  eq 'p95 of one sample = that sample' 42 "$(echo 42 | p95)"
  eq 'p95 of 29 × 1.5 + 1 × 99 = 1.5 (one outlier in 30 is tolerated)' 1.5 "$( { for _ in $(seq 1 29); do echo 1.5; done; echo 99; } | p95)"
  eq 'p95 of 28 × 1.5 + 2 × 99 = 99 (two outliers in 30 are not)' 99 "$( { for _ in $(seq 1 28); do echo 1.5; done; echo 99; echo 99; } | p95)"
  eq 'p95 compares numerically, not as text (9.5 < 10.25 < 100)' 100 "$(printf '%s\n' 100 9.5 10.25 | p95)"
  if printf '' | p95 >/dev/null; then eq 'p95 of no samples fails' 'exit 1' 'exit 0'; else eq 'p95 of no samples fails' x x; fi
  eq 'warm-ups dropped: 3 × 900 + 30 × 2 → p95 2' 2 "$( { echo 900; echo 900; echo 900; for _ in $(seq 1 30); do echo 2; done; } | drop_warmups 30 | p95)"
  if seq 1 32 | drop_warmups 30 >/dev/null; then eq 'warm-ups: 32 values when 33 expected fails' 'exit 1' 'exit 0'; else eq 'warm-ups: 32 values when 33 expected fails' x x; fi
  if seq 1 34 | drop_warmups 30 >/dev/null; then eq 'warm-ups: 34 values when 33 expected fails' 'exit 1' 'exit 0'; else eq 'warm-ups: 34 values when 33 expected fails' x x; fi

  echo "# self-test verdict: T1–T5 p95 50.0 ms pass / 50.1 fail; T6 1500 ms pass / 1501 fail"
  got="$(verdict 50.0 "$DB_P95_LIMIT_MS")"; eq 'T1–T5 p95 50.0 ms → PASS' PASS "$got"
  got="$(verdict 50.1 "$DB_P95_LIMIT_MS")"; eq 'T1–T5 p95 50.1 ms → FAIL' FAIL "$got"
  got="$(verdict 1500 "$GRANT_P95_LIMIT_MS")"; eq 'T6 p95 1500 ms → PASS' PASS "$got"
  got="$(verdict 1501 "$GRANT_P95_LIMIT_MS")"; eq 'T6 p95 1501 ms → FAIL' FAIL "$got"
  if verdict 50.1 "$DB_P95_LIMIT_MS" >/dev/null; then eq 'FAIL verdict exits non-zero' 'exit 1' 'exit 0'; else eq 'FAIL verdict exits non-zero' x x; fi

  echo "# self-test verdict (04 A15, #29): T7 p95 50.0 ms pass / 50.1 fail; T8 1500 ms pass / 1501 fail"
  got="$(verdict 50.0 "$CHECKIN_DB_P95_LIMIT_MS")"; eq 'T7 member_check_in p95 50.0 ms → PASS' PASS "$got"
  got="$(verdict 50.1 "$CHECKIN_DB_P95_LIMIT_MS")"; eq 'T7 member_check_in p95 50.1 ms → FAIL' FAIL "$got"
  got="$(verdict 1500 "$CHECKIN_HTTP_P95_LIMIT_MS")"; eq 'T8 member-checkin p95 1500 ms → PASS' PASS "$got"
  got="$(verdict 1501 "$CHECKIN_HTTP_P95_LIMIT_MS")"; eq 'T8 member-checkin p95 1501 ms → FAIL' FAIL "$got"
  eq 'T7 limit 50 ms, 30 calls (AC-21)' '50 30' "$CHECKIN_DB_P95_LIMIT_MS $CHECKIN_DB_RUNS"
  eq 'T8 limit 1500 ms, 20 calls (AC-21)' '1500 20' "$CHECKIN_HTTP_P95_LIMIT_MS $CHECKIN_HTTP_RUNS"
  eq 'T7 p95 of 29 × 12 + 1 × 400 = 12 (one slow check-in in 30 tolerated)' 12 "$( { for _ in $(seq 1 29); do echo 12; done; echo 400; } | p95)"
  eq 'T8 p95 of 19 × 300 + 1 × 4000 = 300 (one slow call in 20 is tolerated)' 300 "$( { for _ in $(seq 1 19); do echo 300; done; echo 4000; } | p95)"
  eq 'T8 p95 of 18 × 300 + 2 × 4000 = 4000 (two slow calls in 20 are not)' 4000 "$( { for _ in $(seq 1 18); do echo 300; done; echo 4000; echo 4000; } | p95)"

  echo "# self-test verdict (05 A19, #8): T10/T11 p95 50.0 ms pass / 50.1 fail; T12 1500 ms pass / 1501 fail; T14 1000 ms pass / 1001 fail"
  got="$(verdict 50.0 "$QUEUE_DB_P95_LIMIT_MS")"; eq 'T10 staff_queue p95 50.0 ms → PASS' PASS "$got"
  got="$(verdict 50.1 "$QUEUE_DB_P95_LIMIT_MS")"; eq 'T10 staff_queue p95 50.1 ms → FAIL' FAIL "$got"
  got="$(verdict 50.0 "$QUEUE_DB_P95_LIMIT_MS")"; eq 'T11 queue_advance_order p95 50.0 ms → PASS' PASS "$got"
  got="$(verdict 50.1 "$QUEUE_DB_P95_LIMIT_MS")"; eq 'T11 queue_advance_order p95 50.1 ms → FAIL' FAIL "$got"
  got="$(verdict 1500 "$QUEUE_ACTION_HTTP_P95_LIMIT_MS")"; eq 'T12 queue-action p95 1500 ms → PASS' PASS "$got"
  got="$(verdict 1501 "$QUEUE_ACTION_HTTP_P95_LIMIT_MS")"; eq 'T12 queue-action p95 1501 ms → FAIL' FAIL "$got"
  got="$(verdict 1000 "$QUEUE_READ_HTTP_P95_LIMIT_MS")"; eq 'T14 staff_queue read p95 1000 ms → PASS' PASS "$got"
  got="$(verdict 1001 "$QUEUE_READ_HTTP_P95_LIMIT_MS")"; eq 'T14 staff_queue read p95 1001 ms → FAIL' FAIL "$got"
  eq 'T10 queue 150 visits, 50 preparing, 25 completed; 3 + 30 EXPLAIN (AC-25)' '150 50 25 3 30' "$T10_VISITS $T10_PREPARING $T10_COMPLETED $WARMUPS $DB_RUNS"
  eq 'T11 limit 50 ms, 30 calls (AC-25)' '50 30' "$QUEUE_DB_P95_LIMIT_MS $QUEUE_ADVANCE_DB_RUNS"
  eq 'T12 limit 1500 ms, 20 calls (AC-25)' '1500 20' "$QUEUE_ACTION_HTTP_P95_LIMIT_MS $QUEUE_ACTION_HTTP_RUNS"
  eq 'T14 limit 1000 ms, 20 calls (AC-25)' '1000 20' "$QUEUE_READ_HTTP_P95_LIMIT_MS $QUEUE_READ_HTTP_RUNS"
  eq 'stale-visit grace 20 min after center-local midnight (D-54)' 20 "$STALE_GRACE_MIN"
  eq 'T14 p95 of 19 × 300 + 1 × 1500 = 300 (one slow read in 20 is tolerated)' 300 "$( { for _ in $(seq 1 19); do echo 300; done; echo 1500; } | p95)"
  eq 'T14 p95 of 18 × 300 + 2 × 1500 = 1500 (two slow reads in 20 are not)' 1500 "$( { for _ in $(seq 1 18); do echo 300; done; echo 1500; echo 1500; } | p95)"
  eq 'median of 1..5 (shuffled) = 3' 3 "$(printf '%s\n' 4 1 5 3 2 | median)"
  eq 'median of 1..20 = 10.5 (mean of the two middle values)' 10.5 "$(seq 1 20 | median)"
  eq 'median of 9 × 100 + 2 × 250 + 9 × 900 = 250' 250 "$( { for _ in $(seq 1 9); do echo 100; echo 900; done; echo 250; echo 250; } | median)"
  eq 'median compares numerically (9.5, 10.25, 100 → 10.25)' 10.25 "$(printf '%s\n' 100 9.5 10.25 | median)"
  if printf '' | median >/dev/null; then eq 'median of no samples fails' 'exit 1' 'exit 0'; else eq 'median of no samples fails' x x; fi

  echo "# self-test T6 region (D-43 amended): x-sb-edge-region parsed from curl -D headers; only $PINNED_REGION passes"
  local h r
  h="$(mktemp)" || return 1
  printf 'HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nx-sb-edge-region: ap-south-1\r\n\r\n' > "$h"
  eq 'edge region read from headers (CRLF)' ap-south-1 "$(edge_region "$h")"
  printf 'HTTP/2 200\r\nX-SB-Edge-Region: us-east-2\r\n\r\n' > "$h"
  eq 'edge region header name is case-insensitive' us-east-2 "$(edge_region "$h")"
  printf 'HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n' > "$h"
  eq 'missing edge region header → none' none "$(edge_region "$h")"
  printf 'HTTP/1.1 200 OK\r\nx-sb-edge-region: \r\n\r\n' > "$h"
  eq 'empty edge region header → none' none "$(edge_region "$h")"
  rm -f "$h"
  eq 'edge region of a missing header file → none' none "$(edge_region /nonexistent/wp-volume-timing.hdr)"
  if region_ok ap-south-1; then eq 'region ap-south-1 → pinned' ok ok; else eq 'region ap-south-1 → pinned' ok 'not ok'; fi
  for r in us-east-2 ap-south-2 ap-southeast-1 none AP-SOUTH-1 ''; do
    if region_ok "$r"; then eq "region '$r' → not pinned" 'not ok' ok; else eq "region '$r' → not pinned" x x; fi
  done
  eq 'pinned region is ap-south-1 (D-43 amended)' ap-south-1 "$PINNED_REGION"

  if [ "$fail" = 0 ]; then echo "volume-timing self-test: all cases pass"; else echo "volume-timing self-test: FAILURES"; fi
  return "$fail"
}

# ---------------------------------------------------------------------------------------------------------------
# --full

full() {
  # libpq reads PG* variables (host, service file, password file…): drop them all so only the guarded URL counts.
  local v
  while IFS= read -r v; do unset "$v"; done < <(compgen -e | grep '^PG' || true)

  local out_dir="${TIMING_RESULTS_DIR:-$ROOT/test-results}"
  mkdir -p "$out_dir" || { echo "volume-timing: cannot create the results directory" >&2; exit 2; }
  OUT="$out_dir/timing.txt"
  : > "$OUT"

  # 0. P-9 as ruled: missing secret → warn and pass. Only this path exits 0 without a timed run.
  if [ -z "${DEV_DB_URL:-}" ]; then
    say "NOT RUN: DEV_DB_URL secret missing (owner action)"
    echo "::warning::NOT RUN: DEV_DB_URL secret missing (owner action)"
    exit 0
  fi

  # 1. Guards (nothing is sent before all three pass).
  local db_out api_in="${SUPABASE_URL:-}"
  db_out="$(bash "$SCRIPTS/assert-dev-db-url.sh" "$DEV_DB_URL" 2>/dev/null)" || refuse "DEV_DB_URL is not the dev or local database"
  [[ "$db_out" =~ ^ok\ ([a-z0-9]+)$ ]] || refuse "DEV_DB_URL is not the dev or local database"
  local db_ref="${BASH_REMATCH[1]}"
  bash "$SCRIPTS/assert-dev-ref.sh" "$api_in" >/dev/null 2>&1 || refuse "SUPABASE_URL is not an approved non-production project"
  local api_ref
  if [[ "$api_in" =~ ^http://(127\.0\.0\.1|localhost):[0-9]+/?$ ]]; then
    api_ref=local; API="${api_in%/}"
  elif [[ "$api_in" =~ ^https://([a-z0-9]{20})\.supabase\.co/?$ ]]; then
    api_ref="${BASH_REMATCH[1]}"; API="https://$api_ref.supabase.co"
  elif [[ "$api_in" =~ ^[a-z0-9]{20}$ ]]; then
    api_ref="$api_in"; API="https://$api_ref.supabase.co"
  else
    refuse "SUPABASE_URL is not an approved non-production project"
  fi
  [ "$api_ref" = "$db_ref" ] || refuse "SUPABASE_URL and DEV_DB_URL name different projects"

  [ -n "${SUPABASE_ANON_KEY:-}" ] || { say "ERROR: SUPABASE_ANON_KEY is required"; exit 2; }
  [[ "${FIXTURE_PIN:-}" =~ ^[0-9]{6}$ ]] || { say "ERROR: FIXTURE_PIN (6 digits) is required"; exit 2; }
  local run_id
  if [ -n "${GITHUB_RUN_ID:-}" ]; then run_id="${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-1}"; else run_id="local$(date -u +%Y%m%d%H%M%S)"; fi
  [[ "$run_id" =~ ^[A-Za-z0-9-]+$ ]] || { say "ERROR: bad run id"; exit 2; }

  umask 077
  TMP="$(mktemp -d)" || exit 2
  trap 'rm -rf "$TMP"' EXIT

  say "volume timing (D-43): target $([ "$db_ref" = local ] && echo local || echo dev), run $run_id"

  # 2. Counts first (owner via psql), plus the ids the queries need.
  cat > "$TMP/counts.sql" <<'SQL'
select
  (select count(*) from public.credit_ledger e join public.centers c on c.id = e.center_id
     where c.slug in ('vol-a', 'vol-b')),
  (select count(distinct m.user_id) from public.center_memberships m join public.centers c on c.id = m.center_id
     where c.slug in ('vol-a', 'vol-b')),
  (select count(*) from public.centers c where c.slug in ('vol-a', 'vol-b') and c.is_active),
  (select c.id from public.centers c where c.slug = 'vol-a'),
  (select m.id from public.center_memberships m join public.centers c on c.id = m.center_id
     where c.slug = 'vol-a' and m.phone_e164 = '+919000020000'),
  (select m.id from public.center_memberships m join public.centers c on c.id = m.center_id
     where c.slug in ('vol-a', 'vol-b') and m.phone_e164 = '+919000021998' order by c.slug limit 1);
SQL
  run_psql counts "$TMP/counts.sql"
  local n_ledger n_members n_centers vol_a heavy t6
  IFS='|' read -r n_ledger n_members n_centers vol_a heavy t6 < <(head -n 1 "$TMP/counts.out")
  for v in "${n_ledger:-}" "${n_members:-}" "${n_centers:-}"; do
    [[ "$v" =~ ^[0-9]+$ ]] || { say "FAIL: counts query returned no counts"; exit 1; }
  done
  say "counts: vol ledger rows $n_ledger (min $MIN_LEDGER_ROWS), vol members $n_members (min $MIN_MEMBERS), active vol centers $n_centers (want $WANT_CENTERS)"
  if [ "$n_ledger" -lt "$MIN_LEDGER_ROWS" ] || [ "$n_members" -lt "$MIN_MEMBERS" ] || [ "$n_centers" -ne "$WANT_CENTERS" ]; then
    say "FAIL: short seed (run scripts/seed-volume.ts first)"
    exit 1
  fi
  local uuid='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  for v in "${vol_a:-}" "${heavy:-}" "${t6:-}"; do
    [[ "$v" =~ $uuid ]] || { say "FAIL: volume ids missing (vol-a center, member 0001 @ vol-a, member 1999)"; exit 1; }
  done

  # 3. Sign-ins (2 pin-login calls).
  sign_in admin 9000029990 "probe admin"
  sign_in member 9000020000 "member 0001"

  # 4. T1–T5 (EXPLAIN ANALYZE as authenticated) + HTTP round trips (reported).
  local fails=0
  local q_hist20="(select * from public.ledger_history where membership_id = :'heavy' order by created_at desc, id desc limit 20)"
  db_time T1 member "member wallet: my_memberships + first 20 history rows" \
    "select (select json_agg(m) from public.my_memberships m) as wallets, (select json_agg(h) from $q_hist20 h) as history" || fails=$((fails + 1))
  db_time T2 admin "roster default page (50 by name)" \
    "select * from public.member_roster where center_id = :'vol_a' order by display_name, id limit 51" || fails=$((fails + 1))
  db_time T3 admin "roster name search" \
    "select * from public.member_roster where center_id = :'vol_a' and display_name ilike '%Vol 12%' order by display_name, id limit 51" || fails=$((fails + 1))
  db_time T4 admin "roster phone-suffix search" \
    "select * from public.member_roster where center_id = :'vol_a' and phone_e164 like '%0123' order by display_name, id limit 51" || fails=$((fails + 1))
  db_time T5 admin "member detail: roster row + 50 history rows + notes" \
    "select (select json_agg(r) from public.member_roster r where r.id = :'heavy') as row, (select json_agg(x) from (select h.*, n.reason, n.actor_role from (select * from public.ledger_history where membership_id = :'heavy' order by created_at desc, id desc limit 50) h left join public.credit_ledger_notes n on n.entry_id = h.id) x) as history" || fails=$((fails + 1))

  http_time T1 member "my_memberships?select=*"
  http_time T2 admin "member_roster?select=*&center_id=eq.$vol_a&order=display_name,id&limit=51"
  http_time T3 admin "member_roster?select=*&center_id=eq.$vol_a&display_name=ilike.*Vol%2012*&order=display_name,id&limit=51"
  http_time T4 admin "member_roster?select=*&center_id=eq.$vol_a&phone_e164=like.*0123&order=display_name,id&limit=51"
  http_time T5 admin "member_roster?select=*&id=eq.$heavy"

  # 5. T6 console-admin ledger.grant (probe admin → member 1999).
  grant_time "$t6" "$run_id" || fails=$((fails + 1))

  # 5a–5c. 04 A15: T7 member_check_in DB time, T8 member-checkin HTTP time, then the AC-2 reconciliation.
  checkin_db_time || fails=$((fails + 1))
  checkin_http_time || fails=$((fails + 1))
  reconcile || fails=$((fails + 1))

  if [ "$fails" -eq 0 ]; then
    say "RESULT: PASS"
    exit 0
  fi
  say "RESULT: FAIL ($fails gate(s) breached)"
  exit 1
}

say() { printf '%s\n' "$*" | tee -a "$OUT"; }

refuse() {
  say "REFUSED: $1"
  exit 3
}

# Masks error text before it is printed: long digit runs (phones), quoted dotted names (hosts), URLs.
mask() {
  sed -E -e 's#postgres(ql)?://[^[:space:]]*#<url>#g' -e 's#https?://[^[:space:]]*#<url>#g' \
    -e 's/\+?[0-9]{10,}/<digits>/g' -e 's/"[^"]*\.[^"]*"/"<host>"/g'
}

# run_psql <step> <file> [psql -v args…] → stdout in $TMP/<step>.out. Fails the run (exit 1) on a psql error.
run_psql() {
  local step="$1" file="$2"
  shift 2
  if ! psql -X -q -At -F '|' -v ON_ERROR_STOP=1 -v VERBOSITY=terse -v "wp_step=$step" "$@" -f "$file" "$DEV_DB_URL" \
      > "$TMP/$step.out" 2> "$TMP/$step.err"; then
    say "FAIL: psql ($step) failed"
    head -n 5 "$TMP/$step.err" | mask >&2
    exit 1
  fi
}

# sign_in <who> <10-digit phone> <label>: pin-login → $TMP/<who>.token, $TMP/<who>.claims (JWT payload).
sign_in() {
  local who="$1" phone="$2" label="$3" res status
  printf '{"phone":"%s","pin":"%s"}' "$phone" "$FIXTURE_PIN" > "$TMP/$who.login"
  res="$(curl -sS -o "$TMP/$who.resp" -w '%{http_code} %{time_total}' -X POST "$API/functions/v1/pin-login" \
    -H 'content-type: application/json' -H "apikey: $SUPABASE_ANON_KEY" -H "authorization: Bearer $SUPABASE_ANON_KEY" \
    --data-binary @"$TMP/$who.login" 2>/dev/null)"
  status="${res%% *}"
  if [ "$status" != 200 ]; then
    say "FAIL: pin-login ($label) HTTP ${status:-none} $(body_code "$TMP/$who.resp")"
    exit 1
  fi
  if ! node -e '
    const fs = require("fs");
    const [resp, tokFile, claimsFile] = process.argv.slice(1);
    const tok = JSON.parse(fs.readFileSync(resp, "utf8")).access_token;
    if (typeof tok !== "string" || tok.split(".").length !== 3) process.exit(1);
    const claims = JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString("utf8"));
    if (typeof claims.sub !== "string" || typeof claims.session_id !== "string") process.exit(1);
    fs.writeFileSync(tokFile, tok);
    fs.writeFileSync(claimsFile, JSON.stringify(claims));
  ' "$TMP/$who.resp" "$TMP/$who.token" "$TMP/$who.claims" 2>/dev/null; then
    say "FAIL: pin-login ($label) returned no usable access token (sub + session_id)"
    exit 1
  fi
  printf 'authorization: Bearer %s\n' "$(cat "$TMP/$who.token")" > "$TMP/$who.auth"
  rm -f "$TMP/$who.login" "$TMP/$who.resp"
}

# `"code":"…"` of a JSON reply, letters and underscores only (never a message: it may echo a phone).
body_code() {
  local c
  c="$(grep -oE '"code"[[:space:]]*:[[:space:]]*"[a-z_]+"' "$1" 2>/dev/null | head -n 1 | sed -E 's/.*"([a-z_]+)"$/\1/')"
  [ -n "$c" ] && echo "code $c"
}

# db_time <T> <who> <label> <query>: 3 warm-ups + 30 EXPLAIN ANALYZE as authenticated with <who>'s claims.
db_time() {
  local t="$1" who="$2" label="$3" query="$4" claims i p
  claims="$(cat "$TMP/$who.claims")"
  case "$claims" in *'$wpclaims$'*) say "FAIL: $t claims cannot be quoted"; return 1 ;; esac
  {
    for i in $(seq 1 $((WARMUPS + DB_RUNS))); do
      echo 'begin;'
      printf 'select set_config(%s, $wpclaims$%s$wpclaims$, true) \\g /dev/null\n' "'request.jwt.claims'" "$claims"
      echo 'set local role authenticated;'
      printf 'explain (analyze, format json) %s;\n' "$query"
      echo 'rollback;'
    done
  } > "$TMP/$t.sql"
  run_psql "$t" "$TMP/$t.sql" -v "vol_a=$vol_a" -v "heavy=$heavy"
  if ! grep -oE '"Execution Time":[[:space:]]*[0-9.]+' "$TMP/$t.out" | awk '{ print $NF }' \
      | drop_warmups "$DB_RUNS" > "$TMP/$t.samples"; then
    say "$t $label: FAIL (expected $((WARMUPS + DB_RUNS)) EXPLAIN results)"
    return 1
  fi
  p="$(p95 < "$TMP/$t.samples")"
  if within "$p" "$DB_P95_LIMIT_MS"; then
    say "$t $label: db p95 $p ms (limit $DB_P95_LIMIT_MS ms) PASS"
    return 0
  fi
  say "$t $label: db p95 $p ms (limit $DB_P95_LIMIT_MS ms) FAIL"
  return 1
}

# http_time <T> <who> <path>: HTTP round trips through PostgREST as <who>; reported only, never gated.
http_time() {
  local t="$1" who="$2" path="$3" i res codes=''
  : > "$TMP/$t.http"
  for i in $(seq 1 "$HTTP_RUNS"); do
    res="$(curl -sS -o /dev/null -w '%{http_code} %{time_total}' "$API/rest/v1/$path" \
      -H "apikey: $SUPABASE_ANON_KEY" -H @"$TMP/$who.auth" 2>/dev/null)"
    [ "${res%% *}" = 200 ] || codes="${codes} ${res%% *}"
    awk -v s="${res##* }" 'BEGIN { printf "%.1f\n", s * 1000 }' >> "$TMP/$t.http"
  done
  say "$t http p95 $(p95 < "$TMP/$t.http") ms over $HTTP_RUNS calls (reported, not gated)${codes:+; non-200:$codes}"
}

# grant_time <membership id> <run id>: 20 × ledger.grant (1 credit) as the probe admin, pinned to $PINNED_REGION
# (`x-region`, D-43 amended); every reply's x-sb-edge-region must be $PINNED_REGION, then p95 ≤ 1.5 s.
grant_time() {
  local mid="$1" run_id="$2" n res status key p region
  : > "$TMP/T6.samples"
  for n in $(seq 1 "$GRANT_RUNS"); do
    key="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || node -e 'console.log(crypto.randomUUID())')"
    printf '{"action":"ledger.grant","idempotencyKey":"%s","membershipId":"%s","credits":1,"orderId":"VOL-T6-%s-%s"}' \
      "$key" "$mid" "$run_id" "$n" > "$TMP/grant.json"
    rm -f "$TMP/grant.hdr"
    res="$(curl -sS -o "$TMP/grant.resp" -D "$TMP/grant.hdr" -w '%{http_code} %{time_total}' -X POST "$API/functions/v1/console-admin" \
      -H 'content-type: application/json' -H 'x-region: ap-south-1' -H "apikey: $SUPABASE_ANON_KEY" -H @"$TMP/admin.auth" \
      --data-binary @"$TMP/grant.json" 2>/dev/null)"
    status="${res%% *}"
    if [ "$status" != 200 ] || ! grep -qE '"ok"[[:space:]]*:[[:space:]]*true' "$TMP/grant.resp"; then
      say "T6 console-admin ledger.grant: FAIL (call $n: HTTP ${status:-none} $(body_code "$TMP/grant.resp"))"
      return 1
    fi
    region="$(edge_region "$TMP/grant.hdr")"
    if ! region_ok "$region"; then
      say "T6 console-admin ledger.grant: FAIL (call $n: region $region, want $PINNED_REGION; x-sb-edge-region not pinned)"
      return 1
    fi
    awk -v s="${res##* }" 'BEGIN { printf "%.1f\n", s * 1000 }' >> "$TMP/T6.samples"
  done
  p="$(p95 < "$TMP/T6.samples")"
  if within "$p" "$GRANT_P95_LIMIT_MS"; then
    say "T6 console-admin ledger.grant: p95 $p ms over $GRANT_RUNS calls (limit $GRANT_P95_LIMIT_MS ms; region $PINNED_REGION on all) PASS"
    return 0
  fi
  say "T6 console-admin ledger.grant: p95 $p ms over $GRANT_RUNS calls (limit $GRANT_P95_LIMIT_MS ms; region $PINNED_REGION on all) FAIL"
  return 1
}

# 04 A15. SQL of one vol-a active menu item id of kind $1 (lowest code), '' when none.
menu_id_sql() {
  printf "coalesce((select i.id::text from public.menu_items i join public.centers c on c.id = i.center_id where c.slug = 'vol-a' and i.kind = '%s' and i.is_active order by i.code, i.id limit 1), '')" "$1"
}

# checkin_db_time: T7, 30 × member_check_in as owner for volume members 0002–0031 at vol-a, each rolled back. One
# `\;`-joined request per call, so both clock readings are server-side and the deferred visits_complete check
# (`set constraints all immediate`) is inside the window (I-3); the rollback is a separate statement, outside it.
checkin_db_time() {
  local label="member_check_in (owner, $CHECKIN_DB_RUNS calls, rolled back)" n line code ms i=0 p
  local -a lines
  {
    for n in $(seq 2 $((CHECKIN_DB_RUNS + 1))); do
      echo 'begin \;'
      printf "select set_config('wp.actor', coalesce((select m.user_id::text from public.center_memberships m join public.centers c on c.id = m.center_id where c.slug = 'vol-a' and m.phone_e164 = '+91900002%04d'), ''), true), set_config('wp.temp', %s, true), set_config('wp.shake', %s, true) \\\\;\n" \
        $((n - 1)) "$(menu_id_sql tea_temperature)" "$(menu_id_sql shake)"
      echo "select set_config('wp.t0', clock_timestamp()::text, true) \\;"
      echo "select set_config('wp.r', public.member_check_in(nullif(current_setting('wp.actor'), '')::uuid, gen_random_uuid(), repeat('0', 64), 'vol-a', null, true, nullif(current_setting('wp.temp'), '')::uuid, nullif(current_setting('wp.shake'), '')::uuid, null)::text, true) \\;"
      echo 'set constraints all immediate \;'
      echo "select 't7|' || case when x.r ->> 'ok' = 'true' then 'ok' else coalesce(x.r ->> 'code', 'unknown') end || '|' || round((extract(epoch from clock_timestamp() - current_setting('wp.t0')::timestamptz) * 1000)::numeric, 3) from (select nullif(current_setting('wp.r'), '')::jsonb as r) x;"
      echo 'rollback;'
    done
  } > "$TMP/T7.sql"
  run_psql T7 "$TMP/T7.sql"
  mapfile -t lines < <(grep -E '^t7\|' "$TMP/T7.out")
  if [ "${#lines[@]}" -ne "$CHECKIN_DB_RUNS" ]; then
    say "T7 $label: FAIL (expected $CHECKIN_DB_RUNS results, got ${#lines[@]})"
    return 1
  fi
  : > "$TMP/T7.samples"
  for line in "${lines[@]}"; do
    i=$((i + 1))
    IFS='|' read -r _ code ms <<< "$line"
    code="$(printf '%s' "$code" | tr -cd 'a-z_')"
    if [ "$code" != ok ]; then
      say "T7 $label: call $i code ${code:-none}, want ok FAIL"
      return 1
    fi
    if ! [[ "$ms" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
      say "T7 $label: call $i returned no time FAIL"
      return 1
    fi
    echo "$ms" >> "$TMP/T7.samples"
  done
  p="$(p95 < "$TMP/T7.samples")"
  if within "$p" "$CHECKIN_DB_P95_LIMIT_MS"; then
    say "T7 $label: db p95 $p ms (limit $CHECKIN_DB_P95_LIMIT_MS ms) PASS"
    return 0
  fi
  say "T7 $label: db p95 $p ms (limit $CHECKIN_DB_P95_LIMIT_MS ms) FAIL"
  return 1
}

# checkin_http_time: T8, 20 × member-checkin as member 0001 (existing sign-in), pinned to $PINNED_REGION. A reply
# counts only if it is 200 ok:true or 409 active_visit_exists and its x-sb-edge-region is $PINNED_REGION.
checkin_http_time() {
  local label="member-checkin" n res status key p region temp shake uuid='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  printf 'select %s, %s;\n' "$(menu_id_sql tea_temperature)" "$(menu_id_sql shake)" > "$TMP/T8menu.sql"
  run_psql T8menu "$TMP/T8menu.sql"
  IFS='|' read -r temp shake < <(head -n 1 "$TMP/T8menu.out")
  if ! [[ "${temp:-}" =~ $uuid && "${shake:-}" =~ $uuid ]]; then
    say "T8 $label: FAIL (no active vol-a temperature and shake in the menu; run scripts/seed-volume.ts)"
    return 1
  fi
  : > "$TMP/T8.samples"
  for n in $(seq 1 "$CHECKIN_HTTP_RUNS"); do
    key="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || node -e 'console.log(crypto.randomUUID())')"
    printf '{"idempotencyKey":"%s","centerSlug":"vol-a","teaFlavorId":null,"surprise":true,"temperatureId":"%s","shakeId":"%s"}' \
      "$key" "$temp" "$shake" > "$TMP/checkin.json"
    rm -f "$TMP/checkin.hdr"
    res="$(curl -sS -o "$TMP/checkin.resp" -D "$TMP/checkin.hdr" -w '%{http_code} %{time_total}' -X POST "$API/functions/v1/member-checkin" \
      -H 'content-type: application/json' -H 'x-region: ap-south-1' -H "apikey: $SUPABASE_ANON_KEY" -H @"$TMP/member.auth" \
      --data-binary @"$TMP/checkin.json" 2>/dev/null)"
    status="${res%% *}"
    if ! { [ "$status" = 200 ] && grep -qE '"ok"[[:space:]]*:[[:space:]]*true' "$TMP/checkin.resp"; } \
      && ! { [ "$status" = 409 ] && [ "$(body_code "$TMP/checkin.resp")" = "code active_visit_exists" ]; }; then
      say "T8 $label: FAIL (call $n: HTTP ${status:-none} $(body_code "$TMP/checkin.resp"); want 200 ok or 409 active_visit_exists)"
      return 1
    fi
    region="$(edge_region "$TMP/checkin.hdr")"
    if ! region_ok "$region"; then
      say "T8 $label: FAIL (call $n: region $region, want $PINNED_REGION; x-sb-edge-region not pinned)"
      return 1
    fi
    awk -v s="${res##* }" 'BEGIN { printf "%.1f\n", s * 1000 }' >> "$TMP/T8.samples"
  done
  p="$(p95 < "$TMP/T8.samples")"
  if within "$p" "$CHECKIN_HTTP_P95_LIMIT_MS"; then
    say "T8 $label: p95 $p ms over $CHECKIN_HTTP_RUNS calls (limit $CHECKIN_HTTP_P95_LIMIT_MS ms; region $PINNED_REGION on all) PASS"
    return 0
  fi
  say "T8 $label: p95 $p ms over $CHECKIN_HTTP_RUNS calls (limit $CHECKIN_HTTP_P95_LIMIT_MS ms; region $PINNED_REGION on all) FAIL"
  return 1
}

# reconcile: AC-2 over every center of the target (read-only transaction): per center count(debit) = count(visits),
# every visit exactly one −1 debit at its own membership and center, no debit without its visit. Prints only counts.
reconcile() {
  local m v d
  cat > "$TMP/reconcile.sql" <<'SQL'
start transaction read only;
with d as (
  select e.id, e.visit_id, e.membership_id, e.center_id, e.quantity from public.credit_ledger e where e.entry_type = 'debit'
), per_visit as (
  select v.id,
         (select count(*) from d where d.visit_id = v.id) as debits,
         (select count(*) from d where d.visit_id = v.id and d.membership_id = v.membership_id
                                   and d.center_id = v.center_id and d.quantity = -1) as good
    from public.visits v
), per_center as (
  select coalesce(a.center_id, b.center_id) as center_id, coalesce(a.n, 0) as visits, coalesce(b.n, 0) as debits
    from (select v.center_id, count(*) as n from public.visits v group by v.center_id) a
    full join (select d.center_id, count(*) as n from d group by d.center_id) b on b.center_id = a.center_id
)
select (select count(*) from per_visit where debits <> 1 or good <> 1)
     + (select count(*) from d where d.visit_id is null or not exists (select 1 from public.visits v where v.id = d.visit_id))
     + (select count(*) from per_center where visits <> debits),
       (select count(*) from public.visits),
       (select count(*) from d);
rollback;
SQL
  run_psql reconcile "$TMP/reconcile.sql"
  IFS='|' read -r m v d < <(head -n 1 "$TMP/reconcile.out")
  if ! [[ "${m:-}" =~ ^[0-9]+$ && "${v:-}" =~ ^[0-9]+$ && "${d:-}" =~ ^[0-9]+$ ]]; then
    say "reconciliation (AC-2, all of dev, read-only): no usable result FAIL"
    return 1
  fi
  if [ "$m" -eq 0 ]; then
    say "reconciliation (AC-2, all of dev, read-only): 0 mismatches over $v visits / $d debits PASS"
    return 0
  fi
  say "reconciliation (AC-2, all of dev, read-only): $m mismatches over $v visits / $d debits FAIL"
  return 1
}

case "${1:-}" in
  ''|--self-test) self_test; exit $? ;;
  --full) full ;;
  *) echo "usage: volume-timing.test.sh [--self-test|--full]" >&2; exit 2 ;;
esac
