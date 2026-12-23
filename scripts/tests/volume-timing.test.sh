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
#        maint t6-confirm (D-62 amended, 12 Dec): T6 is confirm-on-breach like the DB gates (5j): on a p95 breach one
#        fresh batch of 20 (new keys, orders `VOL-T6-<runId>-r<n>`, region checked on every call); fails only if both
#        p95s breach; a failed call fails at once and is never re-measured; never more than 40 calls.
#     5a. 04 A15 (AC-21, #29, I-3) T7: 30 × member_check_in as owner (psql step `T7`) for volume members 0002–0031
#        (+91 90000 20001…20030; never 0001, which T8 uses) at vol-a, each in one round trip
#        `begin; <t0 = clock_timestamp()>; select public.member_check_in(…); set constraints all immediate;
#        <t1 = clock_timestamp()>` then `rollback;`, so the deferred visits_complete check is inside the timed window
#        and nothing is kept. Stdout `t7|<code>|<ms>` per call; every call must be accepted (`ok`), p95 ≤ 50 ms.
#     5b. T8: psql step `T8menu` (vol-a active temperature id | shake id), then 20 × POST member-checkin as member 0001
#        (the existing sign-in) with `x-region: ap-south-1`; each reply must be 200 ok:true or 409
#        active_visit_exists from region ap-south-1; p95 ≤ 1.5 s.
#     5c. AC-2 reconciliation (psql step `reconcile`, read-only transaction, all of dev, after T8): per center
#        count(debit) = count(visits), every visit exactly one −1 debit at its membership; 0 mismatches. From 07-B
#        (O-10): member visits only, plus "no debit names a guest visit" (B6's PART1_MEMBER_SQL, all of dev).
#     5d. 05 A19 (#8, AC-25) T10: psql step `T10`, ONE transaction as owner ending in its only rollback: member_check_in
#        at vol-a for volume members 0032–0181; 11 A10 (AC-28, spec NFR T10, ruled T-3): the queue is built by owner-role
#        updates of public.orders (no queue function; the one-open-per-owner rule makes the 05 build impossible): 30 teas
#        preparing + 20 ready, each with its own synthetic owner (gen_random_uuid()), 25 teas completed (their shakes
#        queued); a `t10|<active>|<preparing>|<ready>|<completed>` line (must be t10|150|30|20|25), then
#        3 warm-ups + 30 × (set local role authenticated; probe-admin claims; EXPLAIN ANALYZE staff_queue; reset role).
#     5e. T11 (11 A10): psql step `T11`, 30 × `begin; <check-in member n>; <FIFO-first queued tea at vol-a today: state
#        'queued', current service_day, order by queued_at, token_no, id>; t0; queue_start_order(<probe admin>, …, <that
#        order>); set constraints all immediate; t1` then `rollback;`, members 0182–0211; every call ok, p95 ≤ 50 ms.
#     5f. T12: 20 × POST queue-action (probe admin, x-region ap-south-1, random orderId; 11 A10: body action `step`,
#        expectedState `preparing`) → 404 not_found from ap-south-1 only; p95 ≤ 1.5 s, median reported.
#     5g. T14: 20 × GET staff_queue?select=<STAFF_QUEUE_COLUMNS from packages/domain/src/queue.ts, read by node>&
#        center_id=eq.<vol-a>&visit_status=eq.active → 200 + JSON array; p95 ≤ 1 s, median reported.
#     5h. catalog: psql step `catalog` (read-only): wp-close-stale-visits present and every wp-* cron job active.
#     5i. reconciliation parts 2–5: psql step `reconcile05` (read-only, all of dev): refunds, refunds per center,
#        visit/order states (11 A10: `ready` accepted exactly as visit_state_check, AC-5), stale active visits
#        (20-min grace after center-local midnight).
#     5j. maint nightly-green (owner decision 6, 11 Dec): the DB gates T1–T5, T7, T10 and T11 log their distribution
#        (`distribution`) and are re-measured once on a breach (`confirm_on_breach`); a gate fails only if both p95s
#        breach. No limit raised, no median gate; the HTTP gate T6 joins them (maint t6-confirm, see 5); the HTTP gates
#        T8, T12, T14 are unchanged. Distribution and confirm lines go to stdout and
#        $TIMING_RESULTS_DIR/timing-samples.txt; timing.txt keeps one line per gate.
#     5k. 06 step 6 (AC-15) T15, after reconcile05: 20 × POST rpc/tv_board?select=token_no,kind,state, the TV's exact
#        board request (headers apikey (anon key), Content-Type, Accept only; no Authorization, no sign-in), body
#        {"p_center_slug":"vol-a"} → every reply 200 + a JSON array; p95 ≤ 1 s, median reported. HTTP gate: single-shot.
#     5l. T16: psql step `T16`, ONE transaction as owner per measurement ending in its only rollback: T10's 150-visit
#        queue at vol-a (members 0032–0181; 11 A10: T10's owner-role build, ≥ 1 ready row), a `t16|<active>` line
#        (must be t16|150), then 3 warm-ups + 30 × (set local
#        role anon; EXPLAIN ANALYZE tv_board('vol-a'); reset role), no session claims; p95 ≤ 50 ms through db_gate
#        (confirm-on-breach, as T10; a re-measure rebuilds the queue in a fresh transaction).
#     5m. 07 A12 (AC-15; spec NFR T17, plan A-R6) T17, after T16: psql step `T17count` (read-only, audit rows at vol-a;
#        < 1000 → one vacuous FAIL line, nothing else measured), `T17cursor` (read-only, row min(25000, floor(n/2)) of
#        q1's order `occurred_at desc, id desc`, data-derived), `T17rows` (read-only, probe admin claims, `set local role
#        authenticated`: rows of q1, q2, q3a, q3b; q1 0 rows or q3a + q3b 0 rows → vacuous FAIL), then `T17q1`, `T17q2`,
#        `T17q3a`, `T17q3b` each through db_gate (confirm-on-breach): 3 warm-ups + 30 × (read-only transaction, probe
#        admin claims, `set local role authenticated`, EXPLAIN ANALYZE of console_audit_events at vol-a, keyset order,
#        limit 51); p95 ≤ 50 ms per query. q3a/q3b also report their plan's occurred_at Index Cond (not gated).
#     5n. reconciliation part 6: psql step `reconcile07` (read-only, all of dev, after reconcile05): spec 6a–6d, one gate
#        per part; a missing or garbled part fails.
#     5o. 07-B B12 (AC-B11): reconciliation part 7: psql step `reconcile_guest` (read-only, all of dev, after
#        reconcile07; B6's PART7_SQL): 7a guest visits with a ledger row, 7b without one tea + one shake (null user,
#        the visit's center), 7c without exactly one matching visit.guest_created row, plus orphaned rows; one gate
#        per sub-part; a missing or garbled line fails. Parts 3 and 6d count member visits only (B-4 (a)).
#     5p. 11 A10 (AC-27): reconciliation part 8: psql step `reconcile11` (read-only, all of dev, after reconcile_guest;
#        the canonical PART8_SQL of supabase/tests/functions/queue-workflow-concurrency.test.ts minus its per-centre
#        lines): 8a one open order per owner, 8b every preparing/ready order has an owner, 8c FIFO at start (2 s
#        tolerance), 8d owner-served orders have preparing_at ≤ ready_at ≤ served_at, 8e takeovers name two different
#        owners in preparing/ready; one gate per sub-part; a missing or garbled line fails.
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
# 150-visit queue built and rolled back in the same transaction), T11 queue_start_order DB (11 A10; was
# queue_advance_order), T12 queue-action HTTP (refusal path, pinned), T14 staff_queue HTTP read (the read half of
# "interval + 1 s"); medians reported, not gated.
QUEUE_DB_P95_LIMIT_MS=50
QUEUE_ACTION_HTTP_P95_LIMIT_MS=1500
QUEUE_READ_HTTP_P95_LIMIT_MS=1000
QUEUE_START_DB_RUNS=30
QUEUE_ACTION_HTTP_RUNS=20
QUEUE_READ_HTTP_RUNS=20
# 11 A10 (spec NFR T10): 30 teas preparing + 20 ready (synthetic owners), 25 completed; the other 75 teas queued.
T10_VISITS=150
T10_PREPARING=30
T10_READY=20
T10_COMPLETED=25
STALE_GRACE_MIN=20   # reconciliation part 5: 15-min job + 5 min grace after center-local midnight (D-54)
MIN_LEDGER_ROWS=50000
MIN_MEMBERS=2000
WANT_CENTERS=2
# 06 step 6 (AC-15; spec NFR Performance): T15 tv_board anon HTTP read (20 calls, p95 ≤ 1 s, median reported) and T16
# tv_board DB time as anon (3 warm-ups + DB_RUNS EXPLAIN over a 150-visit queue built and rolled back, p95 ≤ 50 ms).
TV_READ_HTTP_P95_LIMIT_MS=1000
TV_READ_HTTP_RUNS=20
TV_DB_P95_LIMIT_MS=50
T16_VISITS=150
# 07 A12 (AC-15; spec NFR Performance T17, plan A-R6): T17 console_audit_events DB as the probe admin, 4 queries (q1 first
# page, q2 rare category + 30 days, q3a/q3b the two reads of a deep older page), 3 warm-ups + DB_RUNS EXPLAIN each,
# p95 ≤ 50 ms each; the q3 cursor is row min(T17_CURSOR_MAX_ROW, floor(n/2)) of q1's order, n = audit rows at vol-a,
# and n < T17_MIN_AUDIT_ROWS is a vacuous gate (FAIL).
AUDIT_DB_P95_LIMIT_MS=50
T17_QUERIES='q1 q2 q3a q3b'
T17_CURSOR_MAX_ROW=25000
T17_MIN_AUDIT_ROWS=1000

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

# maint nightly-green (§6.3 A, owner decision 6): one line describing the samples on stdin (one per line, blank lines
# ignored): `<gate> samples: min <a> / median <b> / p95 <c> / max <d> ms, <k> of <n> over limit`, k = samples strictly
# above limit $2 (equal is not over, as `within`). Numbers only. Exit 1 and no line when there are no samples.
distribution() {
  local gate="$1" limit="$2" s mn mx md p k n
  s="$(awk 'NF { print $1 }')"
  [ -n "$s" ] || return 1
  mn="$(sort -g <<<"$s" | head -n 1)"
  mx="$(sort -g <<<"$s" | tail -n 1)"
  md="$(median <<<"$s")" || return 1
  p="$(p95 <<<"$s")" || return 1
  read -r k n < <(awk -v l="$limit" '{ n++; if (($1 + 0) > (l + 0)) k++ } END { print k + 0, n + 0 }' <<<"$s")
  echo "$gate samples: min $mn / median $md / p95 $p / max $mx ms, $k of $n over limit"
}

# maint nightly-green (§6.3 B, owner decision 6 (b)): confirm_on_breach <gate> <limit_ms> <measure_fn>.
# `<measure_fn> <attempt>` prints detail lines and, last, its p95 (exit non-zero on a failed measurement). The detail
# lines are re-printed unchanged; the verdict line is the last line (formats in nightly_green_self_test's header). A
# p95 over the limit is re-measured exactly once and fails only if the second p95 is over too; a failed measurement is
# never re-measured. The limit is never changed. Prints to stdout only (the caller decides what goes to timing.txt).
confirm_on_breach() {
  local gate="$1" limit="$2" fn="$3" out rc p1 p2 num='^[0-9]+(\.[0-9]+)?$'
  out="$("$fn" 1)"; rc=$?
  p1="$(cob_last "$out")"
  if [ "$rc" -ne 0 ] || ! [[ "$p1" =~ $num ]]; then
    [ -n "$out" ] && printf '%s\n' "$out"
    echo "$gate confirm-on-breach: measurement 1 failed FAIL"
    return 1
  fi
  cob_details "$out"
  if within "$p1" "$limit"; then
    echo "$gate confirm-on-breach: p95 $p1 ms (limit $limit ms) PASS"
    return 0
  fi
  out="$("$fn" 2)"; rc=$?
  p2="$(cob_last "$out")"
  if [ "$rc" -ne 0 ] || ! [[ "$p2" =~ $num ]]; then
    [ -n "$out" ] && printf '%s\n' "$out"
    echo "::warning::$gate p95 $p1 ms over limit $limit ms; re-measured once: measurement failed"
    echo "$gate confirm-on-breach: p95 $p1 ms, re-measure failed FAIL"
    return 1
  fi
  cob_details "$out"
  echo "::warning::$gate p95 $p1 ms over limit $limit ms; re-measured once: p95 $p2 ms"
  if within "$p2" "$limit"; then
    echo "$gate confirm-on-breach: p95 $p1 ms, re-measured $p2 ms (limit $limit ms) PASS"
    return 0
  fi
  echo "$gate confirm-on-breach: p95 $p1 ms, re-measured $p2 ms (limit $limit ms) FAIL"
  return 1
}

# The last non-empty line of $1 / every line of $1 except that one.
cob_last() {
  awk 'NF { l = $0 } END { print l }' <<<"$1"
}
cob_details() {
  awk '{ v[NR] = $0; if (NF) last = NR } END { for (i = 1; i <= NR; i++) if (i != last) print v[i] }' <<<"$1"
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
  got="$(verdict 50.0 "$QUEUE_DB_P95_LIMIT_MS")"; eq 'T11 queue_start_order p95 50.0 ms → PASS' PASS "$got"
  got="$(verdict 50.1 "$QUEUE_DB_P95_LIMIT_MS")"; eq 'T11 queue_start_order p95 50.1 ms → FAIL' FAIL "$got"
  got="$(verdict 1500 "$QUEUE_ACTION_HTTP_P95_LIMIT_MS")"; eq 'T12 queue-action p95 1500 ms → PASS' PASS "$got"
  got="$(verdict 1501 "$QUEUE_ACTION_HTTP_P95_LIMIT_MS")"; eq 'T12 queue-action p95 1501 ms → FAIL' FAIL "$got"
  got="$(verdict 1000 "$QUEUE_READ_HTTP_P95_LIMIT_MS")"; eq 'T14 staff_queue read p95 1000 ms → PASS' PASS "$got"
  got="$(verdict 1001 "$QUEUE_READ_HTTP_P95_LIMIT_MS")"; eq 'T14 staff_queue read p95 1001 ms → FAIL' FAIL "$got"
  eq 'T10 queue 150 visits, 30 preparing, 20 ready, 25 completed; 3 + 30 EXPLAIN (AC-25; 11 A10)' '150 30 20 25 3 30' "$T10_VISITS $T10_PREPARING $T10_READY $T10_COMPLETED $WARMUPS $DB_RUNS"
  eq 'T11 limit 50 ms, 30 calls (AC-25)' '50 30' "$QUEUE_DB_P95_LIMIT_MS $QUEUE_START_DB_RUNS"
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

  nightly_green_self_test
  tv_board_self_test
  audit_read_self_test
  reconcile_guest_self_test
  queue_workflow_self_test

  if [ "$fail" = 0 ]; then echo "volume-timing self-test: all cases pass"; else echo "volume-timing self-test: FAILURES"; fi
  return "$fail"
}

# maint nightly-green T1 (d) (sdlc/maint/nightly-green.md §6.3 A + B; owner ruling 11 Dec 2026, decision 6 (b)).
# Called from self_test (dynamic scope: uses its `eq` and sets its `fail`). Pins two new pure helpers that live next to
# p95/median/verdict, so 06's tv_board gate can reuse them (§11 (ii)):
#   distribution <gate> <limit_ms>   samples on stdin (one per line, blank lines ignored) → one line
#       `<gate> samples: min <a> / median <b> / p95 <c> / max <d> ms, <k> of <n> over limit`
#     numbers as p95/median print them; k = samples strictly above the limit (a sample equal to the limit is not over,
#     as `within`); exit 1 and no line when there are no samples.
#   confirm_on_breach <gate> <limit_ms> <measure_fn>   (DB gates T1–T5, T7, T10, T11, T16 and, from maint t6-confirm,
#     the HTTP gate T6 in --full; the other HTTP gates are single-shot)
#     calls `<measure_fn> 1`; its last non-empty stdout line is the p95, earlier stdout lines are re-printed unchanged.
#     - p95₁ ≤ limit → `<gate> confirm-on-breach: p95 <p1> ms (limit <L> ms) PASS`, exit 0, no re-measure.
#     - p95₁ > limit → `::warning::<gate> p95 <p1> ms over limit <L> ms; re-measured once: p95 <p2> ms` after calling
#       `<measure_fn> 2` once, then
#         p95₂ ≤ limit → `<gate> confirm-on-breach: p95 <p1> ms, re-measured <p2> ms (limit <L> ms) PASS`, exit 0;
#         p95₂ > limit → `<gate> confirm-on-breach: p95 <p1> ms, re-measured <p2> ms (limit <L> ms) FAIL`, exit 1.
#     - a measurement that exits non-zero or whose last line is not a number → a line ending ` FAIL`, exit 1; a failed
#       first measurement is never re-measured (a failed call is a correctness failure, not a slow sample).
#     Never more than 2 measurements; the limit is never changed.
nightly_green_self_test() {
  local d got rc calls
  echo "# self-test (maint nightly-green, decision 6): distribution line and confirm-on-breach verdicts"
  got="$(printf '%s\n' 17 3 30 1 22 9 14 28 5 26 11 19 2 24 7 29 13 21 4 16 27 8 25 10 20 6 23 12 18 15 | distribution T7 25 2>/dev/null)"
  eq 'distribution of 1..30 (shuffled), limit 25' 'T7 samples: min 1 / median 15.5 / p95 29 / max 30 ms, 5 of 30 over limit' "$got"
  got="$(printf '%s\n' 12.5 201.834 3.25 | distribution T11 50 2>/dev/null)"
  eq 'distribution compares numerically (3.25 < 12.5 < 201.834), 1 of 3 over 50' 'T11 samples: min 3.25 / median 12.5 / p95 201.834 / max 201.834 ms, 1 of 3 over limit' "$got"
  got="$(printf '%s\n' 50 50.0 49.9 50.1 '' | distribution T1 50 2>/dev/null)"
  eq 'distribution: a sample equal to the limit is not over (50, 50.0 ≤ 50; 50.1 over); blank line ignored' 'T1 samples: min 49.9 / median 50 / p95 50.1 / max 50.1 ms, 1 of 4 over limit' "$got"
  got="$( { for _ in $(seq 1 28); do echo 12; done; echo 400; echo 401; } | distribution T7 50 2>/dev/null)"
  eq 'distribution: two stalls in 30 (the R7-style breach shape)' 'T7 samples: min 12 / median 12 / p95 400 / max 401 ms, 2 of 30 over limit' "$got"
  got="$(printf '' | distribution T7 50 2>/dev/null)"; rc=$?
  eq 'distribution of no samples → exit 1, no line' 'rc=1 out=' "rc=$rc out=$got"

  d="$(mktemp -d)" || { eq 'confirm-on-breach temp dir' ok 'mktemp failed'; return; }
  # Fake measurement: attempt N prints line N of $d/values ("fail" → exit 1; "junk" → a non-number) after one detail
  # line, and logs N to $d/calls, so the test sees how often and in which order the gate re-measured.
  fake_measure() {
    echo "$1" >> "$d/calls"
    local v; v="$(sed -n "${1}p" "$d/values")"
    echo "detail line of attempt $1"
    [ "$v" = fail ] && return 1
    echo "$v"
  }
  cob() { # values (space separated) → got (stdout), rc, calls (comma-joined attempt numbers)
    printf '%s\n' $1 > "$d/values"; : > "$d/calls"
    local OUT="$d/timing.txt"   # in case the helper reports through say()
    got="$(confirm_on_breach T7 50 fake_measure 2>/dev/null)"; rc=$?
    calls="$(paste -sd, "$d/calls")"
  }

  cob '42'
  eq 'confirm: first p95 42 ≤ 50 → exit 0, measured once' 'rc=0 calls=1' "rc=$rc calls=$calls"
  eq 'confirm: PASS line without re-measure' 'T7 confirm-on-breach: p95 42 ms (limit 50 ms) PASS' "$(tail -n 1 <<<"$got")"
  eq 'confirm: detail lines of the measurement are re-printed' yes "$(grep -Fxq 'detail line of attempt 1' <<<"$got" && echo yes || echo no)"
  eq 'confirm: no warning when the first p95 passes' no "$(grep -q '::warning::' <<<"$got" && echo yes || echo no)"

  cob '50.0'
  eq 'confirm: first p95 50.0 = limit → PASS, measured once' 'rc=0 calls=1' "rc=$rc calls=$calls"

  cob '52.326 40.1'
  eq 'confirm: first 52.326 > 50, second 40.1 ≤ 50 → exit 0, measured twice (1 then 2)' 'rc=0 calls=1,2' "rc=$rc calls=$calls"
  eq 'confirm: warning names the first breach and the re-measure' yes \
    "$(grep -Fxq '::warning::T7 p95 52.326 ms over limit 50 ms; re-measured once: p95 40.1 ms' <<<"$got" && echo yes || echo no)"
  eq 'confirm: PASS line prints both p95s' 'T7 confirm-on-breach: p95 52.326 ms, re-measured 40.1 ms (limit 50 ms) PASS' "$(tail -n 1 <<<"$got")"

  cob '50.1 50.1'
  eq 'confirm: both 50.1 > 50 → exit 1, measured twice' 'rc=1 calls=1,2' "rc=$rc calls=$calls"
  eq 'confirm: FAIL line prints both p95s' 'T7 confirm-on-breach: p95 50.1 ms, re-measured 50.1 ms (limit 50 ms) FAIL' "$(tail -n 1 <<<"$got")"
  eq 'confirm: warning on the first breach also when both breach' yes \
    "$(grep -Fxq '::warning::T7 p95 50.1 ms over limit 50 ms; re-measured once: p95 50.1 ms' <<<"$got" && echo yes || echo no)"

  cob '201.834 299.001 12'
  eq 'confirm: never a third measurement (both breach → FAIL after 2)' 'rc=1 calls=1,2' "rc=$rc calls=$calls"

  cob 'fail 12'
  eq 'confirm: a failed first measurement → exit 1, never re-measured' 'rc=1 calls=1' "rc=$rc calls=$calls"
  eq 'confirm: a failed first measurement prints a FAIL line' yes "$(tail -n 1 <<<"$got" | grep -Eq ' FAIL$' && echo yes || echo no)"

  cob 'junk 12'
  eq 'confirm: a non-number first p95 → exit 1, never re-measured' 'rc=1 calls=1' "rc=$rc calls=$calls"

  cob '60 fail'
  eq 'confirm: a failed re-measure → exit 1 (2 measurements)' 'rc=1 calls=1,2' "rc=$rc calls=$calls"
  eq 'confirm: a failed re-measure prints a FAIL line' yes "$(tail -n 1 <<<"$got" | grep -Eq ' FAIL$' && echo yes || echo no)"

  eq 'confirm-on-breach leaves the DB limits unchanged (decision 6: no limit raised)' '50 50 50' \
    "$DB_P95_LIMIT_MS $CHECKIN_DB_P95_LIMIT_MS $QUEUE_DB_P95_LIMIT_MS"
  rm -rf "$d"
}

# 06 step 6 (AC-15; spec NFR Performance T15/T16; plan R-3 yes). Called from self_test (dynamic scope: uses its `eq`
# and sets its `fail`). Pins the T15/T16 constants that the --full blocks use (written by tester session B):
#   TV_READ_HTTP_P95_LIMIT_MS=1000  TV_READ_HTTP_RUNS=20     T15: 20 anon POSTs of the TV's board request, p95 ≤ 1 s
#   TV_DB_P95_LIMIT_MS=50           T16_VISITS=150           T16: 3 + 30 anon EXPLAIN over a 150-visit queue, p95 ≤ 50 ms
# and the T16 confirm-on-breach verdicts (R-3: T16 goes through confirm_on_breach exactly as T10; T15 is single-shot).
# Unset constants read as `unset`, so these cases fail (not error) until the constants exist.
tv_board_self_test() {
  local got rc calls td
  echo "# self-test verdict (06 step 6, AC-15): T15 1000 ms pass / 1001 fail, 20 calls; T16 50.0 ms pass / 50.1 fail, 3 + 30 EXPLAIN over 150 visits, confirm-on-breach"
  eq 'T15 limit 1000 ms, 20 calls (AC-15)' '1000 20' "${TV_READ_HTTP_P95_LIMIT_MS:-unset} ${TV_READ_HTTP_RUNS:-unset}"
  eq 'T16 limit 50 ms, 150-visit queue, 3 + 30 EXPLAIN (AC-15)' '50 150 3 30' "${TV_DB_P95_LIMIT_MS:-unset} ${T16_VISITS:-unset} $WARMUPS $DB_RUNS"
  got="$(verdict 1000 "${TV_READ_HTTP_P95_LIMIT_MS:-unset}")"; eq 'T15 tv_board anon read p95 1000 ms → PASS' PASS "$got"
  got="$(verdict 1001 "${TV_READ_HTTP_P95_LIMIT_MS:-unset}")"; eq 'T15 tv_board anon read p95 1001 ms → FAIL (limit 1000)' 'FAIL 1000' "$got ${TV_READ_HTTP_P95_LIMIT_MS:-unset}"
  got="$(verdict 50.0 "${TV_DB_P95_LIMIT_MS:-unset}")"; eq 'T16 tv_board p95 50.0 ms → PASS' PASS "$got"
  got="$(verdict 50.1 "${TV_DB_P95_LIMIT_MS:-unset}")"; eq 'T16 tv_board p95 50.1 ms → FAIL (limit 50)' 'FAIL 50' "$got ${TV_DB_P95_LIMIT_MS:-unset}"
  eq 'T15 p95 of 19 × 300 + 1 × 1001 = 300 (one slow read in 20 is tolerated)' 300 "$( { for _ in $(seq 1 19); do echo 300; done; echo 1001; } | p95)"
  eq 'T15 p95 of 18 × 300 + 2 × 1001 = 1001 (two slow reads in 20 are not)' 1001 "$( { for _ in $(seq 1 18); do echo 300; done; echo 1001; echo 1001; } | p95)"

  td="$(mktemp -d)" || { eq 'T16 confirm-on-breach temp dir' ok 'mktemp failed'; return; }
  # Fake T16 measurement: attempt N prints a `t16|150` detail line and line N of $td/values as its p95; logs N.
  tv_fake_measure() {
    echo "$1" >> "$td/calls"
    echo "t16|150"
    sed -n "${1}p" "$td/values"
  }
  tv_cob() { # values (space separated) → got, rc, calls
    printf '%s\n' $1 > "$td/values"; : > "$td/calls"
    got="$(confirm_on_breach T16 "${TV_DB_P95_LIMIT_MS:-unset}" tv_fake_measure 2>/dev/null)"; rc=$?
    calls="$(paste -sd, "$td/calls")"
  }
  tv_cob '50.0'
  eq 'T16 confirm: first p95 50.0 = limit → PASS, measured once' 'rc=0 calls=1' "rc=$rc calls=$calls"
  eq 'T16 confirm: PASS line without re-measure' 'T16 confirm-on-breach: p95 50.0 ms (limit 50 ms) PASS' "$(tail -n 1 <<<"$got")"
  tv_cob '50.1 12.5'
  eq 'T16 confirm: first 50.1 breach, re-measure 12.5 → PASS, measured twice' 'rc=0 calls=1,2' "rc=$rc calls=$calls"
  eq 'T16 confirm: warning names the first breach and the re-measure' yes \
    "$(grep -Fxq '::warning::T16 p95 50.1 ms over limit 50 ms; re-measured once: p95 12.5 ms' <<<"$got" && echo yes || echo no)"
  eq 'T16 confirm: PASS line prints both p95s' 'T16 confirm-on-breach: p95 50.1 ms, re-measured 12.5 ms (limit 50 ms) PASS' "$(tail -n 1 <<<"$got")"
  eq 'T16 confirm: each measurement keeps its own t16|150 line' 2 "$(grep -cx 't16|150' <<<"$got")"
  tv_cob '50.1 50.1'
  eq 'T16 confirm: both 50.1 → FAIL, measured twice' 'rc=1 calls=1,2' "rc=$rc calls=$calls"
  eq 'T16 confirm: FAIL line prints both p95s' 'T16 confirm-on-breach: p95 50.1 ms, re-measured 50.1 ms (limit 50 ms) FAIL' "$(tail -n 1 <<<"$got")"
  rm -rf "$td"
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
  # maint nightly-green: DB gate distributions and confirm-on-breach lines (also in the job log; never in timing.txt).
  SAMPLES_OUT="$out_dir/timing-samples.txt"
  : > "$SAMPLES_OUT"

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

  # 5d–5h. 05 A19 (#8, AC-25, AC-15 catalog): T10 staff_queue DB, T11 queue_start_order DB (both rolled back),
  # T12 queue-action HTTP (refusal path, pinned), T14 staff_queue HTTP read, then the read-only job catalog check.
  queue_db_time || fails=$((fails + 1))
  start_db_time || fails=$((fails + 1))
  queue_action_http_time || fails=$((fails + 1))
  staff_queue_http_time || fails=$((fails + 1))
  catalog_check || fails=$((fails + 1))

  reconcile || fails=$((fails + 1))
  # 5i. 05 A19: reconciliation parts 2–5 (read-only, all of dev); one gate per failing part.
  reconcile05
  fails=$((fails + R05_FAILS))

  # 5k–5l. 06 step 6 (AC-15): T15 tv_board anon HTTP read (single-shot), T16 tv_board anon DB (rolled back).
  tv_board_http_time || fails=$((fails + 1))
  tv_board_db_time || fails=$((fails + 1))

  # 5m–5n. 07 A12 (AC-15): T17 console_audit_events DB (4 queries, confirm-on-breach each), then reconciliation part 6
  # (read-only, all of dev). One gate per failing T17 query (or vacuous check) and per failing part.
  audit_read_time
  fails=$((fails + T17_FAILS))
  reconcile07
  fails=$((fails + R07_FAILS))
  # 5o. 07-B B12 (AC-B11): reconciliation part 7 (guest visits; read-only, all of dev). One gate per failing sub-part.
  reconcile_guest
  fails=$((fails + RG_FAILS))
  # 5p. 11 A10 (AC-27): reconciliation part 8 (queue workflow; read-only, all of dev). One gate per failing sub-part.
  reconcile11
  fails=$((fails + R11_FAILS))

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
    : > "$TMP/psql.failed"   # inside a confirm-on-breach measurement (a subshell): db_gate stops the run, as before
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

# maint nightly-green (owner decision 6): db_gate <gate> <label> <limit> <measure_fn> runs a DB gate (T1–T5, T7, T10,
# T11) through confirm_on_breach. Its output (the measurement's distribution line, a ::warning:: on a first breach,
# the confirm-on-breach verdict) goes to stdout (job log) and $SAMPLES_OUT, never to timing.txt, which keeps exactly
# one gate line in its existing format: `<gate> <label>: db p95 <p> ms (limit <L> ms) PASS|FAIL`, with
# `, re-measured <p2> ms` after the p95 only when the first p95 breached; a failed measurement writes its own FAIL line
# (the text it wrote to $TMP/<gate>.fail). A psql error still stops the run (exit 1), as before.
db_gate() {
  local gate="$1" label="$2" limit="$3" fn="$4" res rc last
  local once='confirm-on-breach: p95 ([0-9.]+) ms \(limit' twice='confirm-on-breach: p95 ([0-9.]+) ms, re-measured ([0-9.]+) ms \(limit'
  rm -f "$TMP/$gate.fail" "$TMP/psql.failed"
  res="$(confirm_on_breach "$gate" "$limit" "$fn")"; rc=$?
  printf '%s\n' "$res" | tee -a "$SAMPLES_OUT"
  [ -f "$TMP/psql.failed" ] && exit 1
  last="$(cob_last "$res")"
  if [ "$rc" -eq 0 ] && [[ "$last" =~ $once ]]; then
    say "$gate $label: db p95 ${BASH_REMATCH[1]} ms (limit $limit ms) PASS"
    return 0
  fi
  if [[ "$last" =~ $twice ]]; then
    if [ "$rc" -eq 0 ]; then
      say "$gate $label: db p95 ${BASH_REMATCH[1]} ms, re-measured ${BASH_REMATCH[2]} ms (limit $limit ms) PASS"
      return 0
    fi
    say "$gate $label: db p95 ${BASH_REMATCH[1]} ms, re-measured ${BASH_REMATCH[2]} ms (limit $limit ms) FAIL"
    return 1
  fi
  if [ -s "$TMP/$gate.fail" ]; then say "$(head -n 1 "$TMP/$gate.fail")"; else say "$gate $label: FAIL (no measurement)"; fi
  return 1
}

# measure_fail <gate> <line>: a failed measurement: records <line> for db_gate's timing.txt line, prints it, exit 1.
measure_fail() {
  printf '%s\n' "$2" > "$TMP/$1.fail"
  printf '%s\n' "$2"
  return 1
}

# db_time <T> <who> <label> <query>: 3 warm-ups + 30 EXPLAIN ANALYZE as authenticated with <who>'s claims; one
# measurement = db_time_measure (arguments passed through M_*), gated by db_gate (confirm-on-breach).
db_time() {
  M_T="$1" M_WHO="$2" M_LABEL="$3" M_QUERY="$4"
  db_gate "$1" "$3" "$DB_P95_LIMIT_MS" db_time_measure
}

db_time_measure() {
  local t="$M_T" who="$M_WHO" label="$M_LABEL" query="$M_QUERY" claims i p
  claims="$(cat "$TMP/$who.claims")"
  case "$claims" in *'$wpclaims$'*) measure_fail "$t" "FAIL: $t claims cannot be quoted"; return 1 ;; esac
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
    measure_fail "$t" "$t $label: FAIL (expected $((WARMUPS + DB_RUNS)) EXPLAIN results)"
    return 1
  fi
  distribution "$t" "$DB_P95_LIMIT_MS" < "$TMP/$t.samples"
  p95 < "$TMP/$t.samples"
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

# grant_time <membership id> <run id>: the T6 gate (maint t6-confirm, D-62 amended): grant_measure through
# confirm_on_breach, like db_gate. Distribution, ::warning:: and confirm-on-breach lines go to stdout and $SAMPLES_OUT;
# timing.txt keeps exactly one T6 line:
#   `T6 console-admin ledger.grant: p95 <p> ms over 20 calls (limit 1500 ms; region ap-south-1 on all) PASS`, or after a
#   breach `… p95 <p1> ms, re-measured <p2> ms over 20 calls each (limit 1500 ms; region ap-south-1 on all) PASS|FAIL`,
#   or a failed call's line (grant_measure's $TMP/T6.fail). A failed call is never re-measured; ≤ 2 batches (40 calls).
grant_time() {
  G_MID="$1" G_RUN_ID="$2"
  local res rc last tail="(limit $GRANT_P95_LIMIT_MS ms; region $PINNED_REGION on all)"
  local once='confirm-on-breach: p95 ([0-9.]+) ms \(limit' twice='confirm-on-breach: p95 ([0-9.]+) ms, re-measured ([0-9.]+) ms \(limit'
  rm -f "$TMP/T6.fail"
  res="$(confirm_on_breach T6 "$GRANT_P95_LIMIT_MS" grant_measure)"; rc=$?
  printf '%s\n' "$res" | tee -a "$SAMPLES_OUT"
  last="$(cob_last "$res")"
  if [ "$rc" -eq 0 ] && [[ "$last" =~ $once ]]; then
    say "T6 console-admin ledger.grant: p95 ${BASH_REMATCH[1]} ms over $GRANT_RUNS calls $tail PASS"
    return 0
  fi
  if [[ "$last" =~ $twice ]]; then
    if [ "$rc" -eq 0 ]; then
      say "T6 console-admin ledger.grant: p95 ${BASH_REMATCH[1]} ms, re-measured ${BASH_REMATCH[2]} ms over $GRANT_RUNS calls each $tail PASS"
      return 0
    fi
    say "T6 console-admin ledger.grant: p95 ${BASH_REMATCH[1]} ms, re-measured ${BASH_REMATCH[2]} ms over $GRANT_RUNS calls each $tail FAIL"
    return 1
  fi
  if [ -s "$TMP/T6.fail" ]; then say "$(head -n 1 "$TMP/T6.fail")"; else say "T6 console-admin ledger.grant: FAIL (no measurement)"; fi
  return 1
}

# grant_measure <attempt>: one batch of 20 × ledger.grant (1 credit, membership $G_MID) as the probe admin, pinned to
# $PINNED_REGION (`x-region`, D-43 amended); a fresh idempotency key per call; order IDs `VOL-T6-<runId>-<n>` (attempt 1)
# or `VOL-T6-<runId>-r<n>` (attempt 2), n = 1…20. Every reply must be 200 + ok:true with x-sb-edge-region =
# $PINNED_REGION, else measure_fail (call numbers within the batch; `re-measure call <n>` in attempt 2) and exit 1.
# Runs in a subshell (confirm_on_breach), so it never calls `say`. Prints the distribution, then the p95 last.
grant_measure() {
  local attempt="$1" n res status key region sfx='' what='call'
  local samples="$TMP/T6.samples.$attempt"
  if [ "$attempt" != 1 ]; then sfx='r'; what='re-measure call'; fi
  : > "$samples"
  for n in $(seq 1 "$GRANT_RUNS"); do
    key="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || node -e 'console.log(crypto.randomUUID())')"
    printf '{"action":"ledger.grant","idempotencyKey":"%s","membershipId":"%s","credits":1,"orderId":"VOL-T6-%s-%s%s"}' \
      "$key" "$G_MID" "$G_RUN_ID" "$sfx" "$n" > "$TMP/grant.json"
    rm -f "$TMP/grant.hdr"
    res="$(curl -sS -o "$TMP/grant.resp" -D "$TMP/grant.hdr" -w '%{http_code} %{time_total}' -X POST "$API/functions/v1/console-admin" \
      -H 'content-type: application/json' -H 'x-region: ap-south-1' -H "apikey: $SUPABASE_ANON_KEY" -H @"$TMP/admin.auth" \
      --data-binary @"$TMP/grant.json" 2>/dev/null)"
    status="${res%% *}"
    if [ "$status" != 200 ] || ! grep -qE '"ok"[[:space:]]*:[[:space:]]*true' "$TMP/grant.resp"; then
      measure_fail T6 "T6 console-admin ledger.grant: FAIL ($what $n: HTTP ${status:-none} $(body_code "$TMP/grant.resp"))"
      return 1
    fi
    region="$(edge_region "$TMP/grant.hdr")"
    if ! region_ok "$region"; then
      measure_fail T6 "T6 console-admin ledger.grant: FAIL ($what $n: region $region, want $PINNED_REGION; x-sb-edge-region not pinned)"
      return 1
    fi
    awk -v s="${res##* }" 'BEGIN { printf "%.1f\n", s * 1000 }' >> "$samples"
  done
  distribution T6 "$GRANT_P95_LIMIT_MS" < "$samples"
  p95 < "$samples"
}

# 04 A15. SQL of one vol-a active menu item id of kind $1 (lowest code), '' when none.
menu_id_sql() {
  printf "coalesce((select i.id::text from public.menu_items i join public.centers c on c.id = i.center_id where c.slug = 'vol-a' and i.kind = '%s' and i.is_active order by i.code, i.id limit 1), '')" "$1"
}

# checkin_db_time: T7, 30 × member_check_in as owner for volume members 0002–0031 at vol-a, each rolled back. One
# `\;`-joined request per call, so both clock readings are server-side and the deferred visits_complete check
# (`set constraints all immediate`) is inside the window (I-3); the rollback is a separate statement, outside it.
checkin_db_time() {
  db_gate T7 "member_check_in (owner, $CHECKIN_DB_RUNS calls, rolled back)" "$CHECKIN_DB_P95_LIMIT_MS" checkin_db_measure
}

checkin_db_measure() {
  local label="member_check_in (owner, $CHECKIN_DB_RUNS calls, rolled back)" n line code ms i=0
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
    measure_fail T7 "T7 $label: FAIL (expected $CHECKIN_DB_RUNS results, got ${#lines[@]})"
    return 1
  fi
  : > "$TMP/T7.samples"
  for line in "${lines[@]}"; do
    i=$((i + 1))
    IFS='|' read -r _ code ms <<< "$line"
    code="$(printf '%s' "$code" | tr -cd 'a-z_')"
    if [ "$code" != ok ]; then
      measure_fail T7 "T7 $label: call $i code ${code:-none}, want ok FAIL"
      return 1
    fi
    if ! [[ "$ms" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
      measure_fail T7 "T7 $label: call $i returned no time FAIL"
      return 1
    fi
    echo "$ms" >> "$TMP/T7.samples"
  done
  distribution T7 "$CHECKIN_DB_P95_LIMIT_MS" < "$TMP/T7.samples"
  p95 < "$TMP/T7.samples"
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

# reconcile: AC-2 over every center of the target (read-only transaction), member visits only (07-B, O-10 = ruled #11):
# every member visit exactly one −1 debit at its own membership and center, no debit without its member visit, per
# center count(debit) = count(member visits), and no debit names a guest visit. Prints only counts
# `<m>|<member visits>|<debits>`. The SQL is B6's canonical PART1_MEMBER_SQL (supabase/tests/functions/
# admin-sql-concurrency.test.ts) verbatim, minus the lines carrying its one-center predicate (N-5: all of dev here).
reconcile() {
  local m v d
  cat > "$TMP/reconcile.sql" <<'SQL'
start transaction read only;
with d as (
  select e.id, e.visit_id, e.membership_id, e.center_id, e.quantity
    from public.credit_ledger e
   where e.entry_type = 'debit'
), mv as (
  select v.id, v.membership_id, v.center_id
    from public.visits v
   where v.kind = 'member'
), per_visit as (
  select mv.id,
         (select count(*) from d where d.visit_id = mv.id) as debits,
         (select count(*) from d where d.visit_id = mv.id and d.membership_id = mv.membership_id
                                   and d.center_id = mv.center_id and d.quantity = -1) as good
    from mv
), per_center as (
  select coalesce(a.center_id, b.center_id) as center_id, coalesce(a.n, 0) as visits, coalesce(b.n, 0) as debits
    from (select mv.center_id, count(*) as n from mv group by mv.center_id) a
    full join (select d.center_id, count(*) as n from d group by d.center_id) b on b.center_id = a.center_id
)
select ((select count(*) from per_visit where debits <> 1 or good <> 1)
      + (select count(*) from d where d.visit_id is null or not exists (select 1 from mv where mv.id = d.visit_id))
      + (select count(*) from per_center where visits <> debits)
      + (select count(*) from d join public.visits g on g.id = d.visit_id where g.kind = 'guest'))::int as m,
       (select count(*) from mv)::int as visits,
       (select count(*) from d)::int as debits;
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

# ---------------------------------------------------------------------------------------------------------------
# 05 A19 (#8, AC-25, AC-15 catalog; spec NFR Performance, Test strategy §7)

# The probe admin's user id (JWT `sub` of the existing sign-in), '' when unusable.
admin_sub() {
  local c
  c="$(cat "$TMP/admin.claims" 2>/dev/null)"
  if [[ "$c" =~ \"sub\":\"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\" ]]; then
    echo "${BASH_REMATCH[1]}"
  fi
}

# queue_build_sql <setting>: 11 A10 (spec NFR T10, ruled T-3). Prints the owner-role build of the T10/T16 queue over
# the visits whose ids are in the transaction setting <setting> (comma-joined), teas in token order: the first
# T10_PREPARING + T10_READY + T10_COMPLETED teas start (queued → preparing) with their own synthetic owner each
# (owner_id = gen_random_uuid(); orders_before_update requires a non-null owner at the start and keeps it after), the
# teas after the first T10_PREPARING go on to ready, the last T10_COMPLETED of them on to served and completed, and the
# shakes of the completed teas unlock (locked → queued), so every visit keeps a consistent shape. No queue function
# (the one-open-per-owner rule allows one open order per actor), no audit row; the caller's transaction rolls back.
queue_build_sql() {
  local ids="string_to_array(nullif(current_setting('$1'), ''), ',')::uuid[]"
  local teas="select o.id from public.orders o join public.visits v on v.id = o.visit_id where o.kind = 'tea' and v.id = any ($ids) order by v.token_no"
  cat <<SQL
update public.orders t set state = 'preparing', owner_id = gen_random_uuid()
 where t.id in ($teas limit $((T10_PREPARING + T10_READY + T10_COMPLETED)));
update public.orders t set state = 'ready'
 where t.id in ($teas offset $T10_PREPARING limit $((T10_READY + T10_COMPLETED)));
update public.orders t set state = 'served'
 where t.id in ($teas offset $((T10_PREPARING + T10_READY)) limit $T10_COMPLETED);
update public.orders t set state = 'completed'
 where t.id in ($teas offset $((T10_PREPARING + T10_READY)) limit $T10_COMPLETED);
update public.orders s set state = 'queued'
 where s.kind = 'shake' and s.state = 'locked'
   and s.visit_id in (select o.visit_id from public.orders o
                       where o.kind = 'tea' and o.state = 'completed' and o.visit_id = any ($ids));
SQL
}

# queue_db_time: T10. One transaction as owner: 150 check-ins (members 0032–0181) at vol-a, the owner-role queue build
# (queue_build_sql: 30 preparing + 20 ready teas with synthetic owners, 25 completed), the `t10|…` line, then 3
# warm-ups + 30 EXPLAIN ANALYZE of staff_queue as authenticated with the probe admin's claims; the single rollback
# comes last.
queue_db_time() {
  db_gate T10 "staff_queue ($T10_VISITS-visit queue, rolled back)" "$QUEUE_DB_P95_LIMIT_MS" queue_db_measure
}

queue_db_measure() {
  local label="staff_queue ($T10_VISITS-visit queue, rolled back)" claims admin n phones='' line
  admin="$(admin_sub)"
  claims="$(cat "$TMP/admin.claims")"
  if [ -z "$admin" ]; then measure_fail T10 "T10 $label: FAIL (probe admin sign-in has no user id)"; return 1; fi
  case "$claims" in *'$wpclaims$'*) measure_fail T10 "T10 $label: FAIL (claims cannot be quoted)"; return 1 ;; esac
  for n in $(seq 32 $((32 + T10_VISITS - 1))); do
    phones="${phones:+$phones, }'+91900002$(printf '%04d' $((n - 1)))'"
  done
  {
    echo 'begin;'
    printf "select set_config('wp.temp', %s, true), set_config('wp.shake', %s, true), set_config('wp.admin', :'admin', true) \\\\g /dev/null\n" \
      "$(menu_id_sql tea_temperature)" "$(menu_id_sql shake)"
    cat <<SQL
do \$wp\$
declare
  p text;
  r jsonb;
  ids text[] := '{}';
begin
  foreach p in array array[$phones] loop
    r := public.member_check_in(
           (select m.user_id from public.center_memberships m join public.centers c on c.id = m.center_id
             where c.slug = 'vol-a' and m.phone_e164 = p),
           gen_random_uuid(), repeat('0', 64), 'vol-a', null, true,
           nullif(current_setting('wp.temp'), '')::uuid, nullif(current_setting('wp.shake'), '')::uuid, null);
    ids := array_append(ids, r ->> 'visitId');
  end loop;
  perform set_config('wp.t10', array_to_string(ids, ','), true);
end
\$wp\$;
$(queue_build_sql wp.t10)
select 't10|' || count(*) filter (where v.status = 'active') || '|' || count(*) filter (where t.state = 'preparing')
       || '|' || count(*) filter (where t.state = 'ready') || '|' || count(*) filter (where t.state = 'completed')
  from public.visits v join public.orders t on t.visit_id = v.id and t.kind = 'tea'
 where v.id = any (string_to_array(nullif(current_setting('wp.t10'), ''), ',')::uuid[]);
SQL
    for n in $(seq 1 $((WARMUPS + DB_RUNS))); do
      printf 'select set_config(%s, $wpclaims$%s$wpclaims$, true) \\g /dev/null\n' "'request.jwt.claims'" "$claims"
      echo 'set local role authenticated;'
      echo "explain (analyze, format json) select * from public.staff_queue where center_id = :'vol_a' and visit_status = 'active';"
      echo 'reset role;'
    done
    echo 'rollback;'
  } > "$TMP/T10.sql"
  run_psql T10 "$TMP/T10.sql" -v "vol_a=$vol_a" -v "admin=$admin"
  line="$(grep -m 1 -E '^t10\|' "$TMP/T10.out" | tr -cd '0-9t|')"
  if [ "$line" != "t10|$T10_VISITS|$T10_PREPARING|$T10_READY|$T10_COMPLETED" ]; then
    measure_fail T10 "T10 $label: FAIL (queue not built: want t10|$T10_VISITS|$T10_PREPARING|$T10_READY|$T10_COMPLETED, got ${line:-no line})"
    return 1
  fi
  if ! grep -oE '"Execution Time":[[:space:]]*[0-9.]+' "$TMP/T10.out" | awk '{ print $NF }' \
      | drop_warmups "$DB_RUNS" > "$TMP/T10.samples"; then
    measure_fail T10 "T10 $label: FAIL (expected $((WARMUPS + DB_RUNS)) EXPLAIN results)"
    return 1
  fi
  distribution T10 "$QUEUE_DB_P95_LIMIT_MS" < "$TMP/T10.samples"
  p95 < "$TMP/T10.samples"
}

# start_db_time: T11 (11 A10, spec NFR T11), 30 × (check-in of member n, then the FIFO-first queued tea at vol-a in
# the current service day (state 'queued', order by queued_at, token_no, id: the function's own FIFO read) is picked
# before the timed window, then the timed queue_start_order of that order as the probe admin, deferred checks inside
# the window), each rolled back; members 0182–0211, as owner. Every call must answer ok.
start_db_time() {
  db_gate T11 "queue_start_order (owner, $QUEUE_START_DB_RUNS calls, rolled back)" "$QUEUE_DB_P95_LIMIT_MS" start_db_measure
}

start_db_measure() {
  local label="queue_start_order (owner, $QUEUE_START_DB_RUNS calls, rolled back)" admin n line code ms i=0
  local -a lines
  admin="$(admin_sub)"
  if [ -z "$admin" ]; then measure_fail T11 "T11 $label: FAIL (probe admin sign-in has no user id)"; return 1; fi
  {
    for n in $(seq 182 $((182 + QUEUE_START_DB_RUNS - 1))); do
      echo 'begin \;'
      printf "select set_config('wp.actor', coalesce((select m.user_id::text from public.center_memberships m join public.centers c on c.id = m.center_id where c.slug = 'vol-a' and m.phone_e164 = '+91900002%04d'), ''), true), set_config('wp.temp', %s, true), set_config('wp.shake', %s, true), set_config('wp.admin', :'admin', true) \\\\;\n" \
        $((n - 1)) "$(menu_id_sql tea_temperature)" "$(menu_id_sql shake)"
      echo "select set_config('wp.v', coalesce(public.member_check_in(nullif(current_setting('wp.actor'), '')::uuid, gen_random_uuid(), repeat('0', 64), 'vol-a', null, true, nullif(current_setting('wp.temp'), '')::uuid, nullif(current_setting('wp.shake'), '')::uuid, null) ->> 'visitId', ''), true) \\;"
      echo "select set_config('wp.tea', coalesce((select o.id::text from public.orders o join public.visits v on v.id = o.visit_id join public.centers c on c.id = o.center_id where c.slug = 'vol-a' and o.kind = 'tea' and o.state = 'queued' and v.service_day = private.service_day(c.timezone, now()) order by o.queued_at, v.token_no, o.id limit 1), ''), true) \\;"
      echo "select set_config('wp.t0', clock_timestamp()::text, true) \\;"
      echo "select set_config('wp.r', public.queue_start_order(current_setting('wp.admin')::uuid, gen_random_uuid(), repeat('0', 64), nullif(current_setting('wp.tea'), '')::uuid)::text, true) \\;"
      echo 'set constraints all immediate \;'
      echo "select 't11|' || case when x.r ->> 'ok' = 'true' then 'ok' else coalesce(x.r ->> 'code', 'unknown') end || '|' || round((extract(epoch from clock_timestamp() - current_setting('wp.t0')::timestamptz) * 1000)::numeric, 3) from (select nullif(current_setting('wp.r'), '')::jsonb as r) x;"
      echo 'rollback;'
    done
  } > "$TMP/T11.sql"
  run_psql T11 "$TMP/T11.sql" -v "admin=$admin"
  mapfile -t lines < <(grep -E '^t11\|' "$TMP/T11.out")
  if [ "${#lines[@]}" -ne "$QUEUE_START_DB_RUNS" ]; then
    measure_fail T11 "T11 $label: FAIL (expected $QUEUE_START_DB_RUNS results, got ${#lines[@]})"
    return 1
  fi
  : > "$TMP/T11.samples"
  for line in "${lines[@]}"; do
    i=$((i + 1))
    IFS='|' read -r _ code ms <<< "$line"
    code="$(printf '%s' "$code" | tr -cd 'a-z_')"
    if [ "$code" != ok ]; then
      measure_fail T11 "T11 $label: call $i code ${code:-none}, want ok FAIL"
      return 1
    fi
    if ! [[ "$ms" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
      measure_fail T11 "T11 $label: call $i returned no time FAIL"
      return 1
    fi
    echo "$ms" >> "$TMP/T11.samples"
  done
  distribution T11 "$QUEUE_DB_P95_LIMIT_MS" < "$TMP/T11.samples"
  p95 < "$TMP/T11.samples"
}

# A fresh random UUID (idempotency keys, T12 order ids).
new_uuid() {
  cat /proc/sys/kernel/random/uuid 2>/dev/null || node -e 'console.log(crypto.randomUUID())'
}

# queue_action_http_time: T12, 20 × queue-action `step` (expectedState preparing; 11 A10) of a random (absent) order
# as the probe admin, pinned to $PINNED_REGION. A reply counts only if it is 404 not_found from x-sb-edge-region
# $PINNED_REGION (nothing written).
queue_action_http_time() {
  local label="queue-action" n res status p m region
  : > "$TMP/T12.samples"
  for n in $(seq 1 "$QUEUE_ACTION_HTTP_RUNS"); do
    printf '{"action":"step","idempotencyKey":"%s","orderId":"%s","expectedState":"preparing"}' \
      "$(new_uuid)" "$(new_uuid)" > "$TMP/queue.json"
    rm -f "$TMP/queue.hdr"
    res="$(curl -sS -o "$TMP/queue.resp" -D "$TMP/queue.hdr" -w '%{http_code} %{time_total}' -X POST "$API/functions/v1/queue-action" \
      -H 'content-type: application/json' -H 'x-region: ap-south-1' -H "apikey: $SUPABASE_ANON_KEY" -H @"$TMP/admin.auth" \
      --data-binary @"$TMP/queue.json" 2>/dev/null)"
    status="${res%% *}"
    if ! { [ "$status" = 404 ] && [ "$(body_code "$TMP/queue.resp")" = "code not_found" ]; }; then
      say "T12 $label: FAIL (call $n: HTTP ${status:-none} $(body_code "$TMP/queue.resp"); want 404 not_found)"
      return 1
    fi
    region="$(edge_region "$TMP/queue.hdr")"
    if ! region_ok "$region"; then
      say "T12 $label: FAIL (call $n: region $region, want $PINNED_REGION; x-sb-edge-region not pinned)"
      return 1
    fi
    awk -v s="${res##* }" 'BEGIN { printf "%.1f\n", s * 1000 }' >> "$TMP/T12.samples"
  done
  p="$(p95 < "$TMP/T12.samples")"
  m="$(median < "$TMP/T12.samples")"
  if within "$p" "$QUEUE_ACTION_HTTP_P95_LIMIT_MS"; then
    say "T12 $label: p95 $p ms, median $m ms over $QUEUE_ACTION_HTTP_RUNS calls (limit $QUEUE_ACTION_HTTP_P95_LIMIT_MS ms; region $PINNED_REGION on all) PASS"
    return 0
  fi
  say "T12 $label: p95 $p ms, median $m ms over $QUEUE_ACTION_HTTP_RUNS calls (limit $QUEUE_ACTION_HTTP_P95_LIMIT_MS ms; region $PINNED_REGION on all) FAIL"
  return 1
}

# staff_queue_http_time: T14, 20 × GET staff_queue as the probe admin with the app's column list, read at run time
# from @wp/domain (architect N-5: imported by node, never parsed as text); every reply 200 and a JSON array.
staff_queue_http_time() {
  local label="staff_queue read" cols n res bad p m
  local -a statuses
  cols="$(node --input-type=module -e 'const { pathToFileURL } = await import("node:url"); const q = await import(pathToFileURL(process.argv[1]).href); process.stdout.write(q.STAFF_QUEUE_COLUMNS.join(","));' "$ROOT/packages/domain/src/queue.ts" 2>/dev/null)"
  if ! [[ "$cols" =~ ^[a-z_]+(,[a-z_]+)*$ ]]; then
    say "T14 $label: FAIL (could not read STAFF_QUEUE_COLUMNS from @wp/domain)"
    return 1
  fi
  : > "$TMP/T14.samples"
  for n in $(seq 1 "$QUEUE_READ_HTTP_RUNS"); do
    res="$(curl -sS -o "$TMP/T14.$n.json" -w '%{http_code} %{time_total}' \
      "$API/rest/v1/staff_queue?select=$cols&center_id=eq.$vol_a&visit_status=eq.active" \
      -H "apikey: $SUPABASE_ANON_KEY" -H @"$TMP/admin.auth" 2>/dev/null)"
    statuses[n]="${res%% *}"
    awk -v s="${res##* }" 'BEGIN { printf "%.1f\n", s * 1000 }' >> "$TMP/T14.samples"
  done
  # The first reply (1-based) whose body is not a JSON array, 0 when all are.
  bad="$(node -e '
    const fs = require("fs");
    const [dir, n] = process.argv.slice(1);
    for (let i = 1; i <= Number(n); i++) {
      let ok = false;
      try { ok = Array.isArray(JSON.parse(fs.readFileSync(`${dir}/T14.${i}.json`, "utf8"))); } catch { ok = false; }
      if (!ok) { console.log(i); process.exit(0); }
    }
    console.log(0);
  ' "$TMP" "$QUEUE_READ_HTTP_RUNS" 2>/dev/null)"
  [[ "$bad" =~ ^[0-9]+$ ]] || bad=1
  for n in $(seq 1 "$QUEUE_READ_HTTP_RUNS"); do
    if [ "${statuses[n]:-}" != 200 ]; then
      say "T14 $label: FAIL (call $n: HTTP ${statuses[n]:-none} $(body_code "$TMP/T14.$n.json"); want 200 and a JSON array)"
      return 1
    fi
    if [ "$n" = "$bad" ]; then
      say "T14 $label: FAIL (call $n: HTTP 200 but the body is not a JSON array)"
      return 1
    fi
  done
  p="$(p95 < "$TMP/T14.samples")"
  m="$(median < "$TMP/T14.samples")"
  if within "$p" "$QUEUE_READ_HTTP_P95_LIMIT_MS"; then
    say "T14 $label: p95 $p ms, median $m ms over $QUEUE_READ_HTTP_RUNS calls (limit $QUEUE_READ_HTTP_P95_LIMIT_MS ms) PASS"
    return 0
  fi
  say "T14 $label: p95 $p ms, median $m ms over $QUEUE_READ_HTTP_RUNS calls (limit $QUEUE_READ_HTTP_P95_LIMIT_MS ms) FAIL"
  return 1
}

# catalog_check: the pg_cron job catalog, read-only. wp-close-stale-visits must exist and every wp-* job be active.
catalog_check() {
  local label="catalog (cron.job wp-*, read-only)" line name act n=0 bad='' missing=1 garbled=0
  cat > "$TMP/catalog.sql" <<'SQL'
start transaction read only;
select j.jobname, j.active from cron.job j where j.jobname like 'wp-%' order by j.jobname;
rollback;
SQL
  run_psql catalog "$TMP/catalog.sql"
  while IFS= read -r line || [ -n "$line" ]; do
    [ -z "$line" ] && continue
    if ! [[ "$line" =~ ^(wp-[a-z0-9-]+)\|([tf])$ ]]; then garbled=1; continue; fi
    name="${BASH_REMATCH[1]}"; act="${BASH_REMATCH[2]}"
    n=$((n + 1))
    [ "$name" = wp-close-stale-visits ] && missing=0
    [ "$act" = t ] || bad="${bad:+$bad, }$name"
  done < "$TMP/catalog.out"
  if [ "$garbled" = 1 ]; then
    say "$label: unreadable output, wp-close-stale-visits not confirmed FAIL"
    return 1
  fi
  if [ "$missing" = 1 ]; then
    say "$label: wp-close-stale-visits missing FAIL"
    return 1
  fi
  if [ -n "$bad" ]; then
    say "$label: inactive: $bad FAIL"
    return 1
  fi
  say "$label: wp-close-stale-visits present, $n wp-* job(s) all active PASS"
  return 0
}

# reconcile05: reconciliation parts 2–5 over every center of the target (read-only transaction). Prints only counts.
# Sets R05_FAILS to the number of failing parts (a missing or garbled part fails).
reconcile05() {
  local part line m t what
  R05_FAILS=0
  cat > "$TMP/reconcile05.sql" <<'SQL'
start transaction read only;
-- Part 2: every refund is +1 on a cancelled visit of the same membership whose shake is cancelled, which has its −1
-- debit; at most one refund per visit; a notes row with a reason by staff or a center admin; and an audit row
-- (credit.refunded naming the entry, or visit.cancelled whose after.refund_entry_id names it).
with r as (
  select e.id, e.visit_id, e.membership_id, e.center_id, e.quantity from public.credit_ledger e where e.entry_type = 'refund'
)
select 'r2|' || count(*) filter (where not coalesce(
         r.quantity = 1
         and exists (select 1 from public.visits v
                      where v.id = r.visit_id and v.membership_id = r.membership_id and v.center_id = r.center_id
                        and v.status = 'cancelled')
         and exists (select 1 from public.orders o where o.visit_id = r.visit_id and o.kind = 'shake' and o.state = 'cancelled')
         and exists (select 1 from public.credit_ledger d
                      where d.entry_type = 'debit' and d.quantity = -1 and d.visit_id = r.visit_id
                        and d.membership_id = r.membership_id)
         and (select count(*) from r x where x.visit_id = r.visit_id) = 1
         and exists (select 1 from public.credit_ledger_notes n
                      where n.entry_id = r.id and n.reason is not null and n.actor_role in ('staff', 'center_admin'))
         and exists (select 1 from public.audit_events a
                      where (a.object_type = 'ledger_entry' and a.object_id = r.id and a.action = 'credit.refunded')
                         or (a.object_type = 'visit' and a.object_id = r.visit_id and a.action = 'visit.cancelled'
                             and a.after ->> 'refund_entry_id' = r.id::text)), false))
       || '|' || count(*)
  from r;
-- Part 3: per center, count(refund) ≤ count(cancelled member visits) (07-B B-4 (a): guests are never refunded).
select 'r3|' || count(*) filter (where coalesce(f.n, 0) > coalesce(cv.n, 0)) || '|' || count(*)
  from public.centers c
  left join (select e.center_id, count(*) as n from public.credit_ledger e where e.entry_type = 'refund' group by e.center_id) f
         on f.center_id = c.id
  left join (select v.center_id, count(*) as n from public.visits v where v.status = 'cancelled' and v.kind = 'member' group by v.center_id) cv
         on cv.center_id = c.id;
-- Part 4 (AC-13): every visit has exactly one tea and one shake order, and its status and their states form one of
-- the consistent shapes (the visit_state_check rule; 11 A10, AC-5: ready in the active branch).
select 'r4|' || count(*) filter (where not coalesce(x.n = 2 and case x.status
           when 'active' then x.tea in ('queued', 'preparing', 'ready', 'served', 'completed')
                              and (x.tea <> 'completed' or x.shake in ('queued', 'preparing', 'ready'))
                              and (x.tea = 'completed' or x.shake = 'locked')
           when 'completed' then x.tea = 'completed' and x.shake = 'served'
           when 'cancelled' then x.tea in ('served', 'completed', 'cancelled') and x.shake = 'cancelled'
         end, false))
       || '|' || count(*)
  from (select v.status,
               (select count(*) from public.orders o where o.visit_id = v.id) as n,
               (select o.state from public.orders o where o.visit_id = v.id and o.kind = 'tea' limit 1) as tea,
               (select o.state from public.orders o where o.visit_id = v.id and o.kind = 'shake' limit 1) as shake
          from public.visits v) x;
-- Part 5 (D-54): active visits from an earlier service day than their center's current one. Past grace once 20 min
-- have passed since the center-local midnight (15-min job + 5 min), or when the visit is older than yesterday.
select 'r5|' || count(*) filter (where s.day_age > 1 or s.since_midnight >= interval '20 min')
       || '|' || count(*) filter (where not (s.day_age > 1 or s.since_midnight >= interval '20 min'))
  from (select (now() at time zone c.timezone)::date - v.service_day as day_age,
               (now() at time zone c.timezone) - (now() at time zone c.timezone)::date::timestamp as since_midnight
          from public.visits v join public.centers c on c.id = v.center_id
         where v.status = 'active' and v.service_day < (now() at time zone c.timezone)::date) s;
rollback;
SQL
  run_psql reconcile05 "$TMP/reconcile05.sql"
  for part in 2 3 4 5; do
    case "$part" in
      2) what="reconciliation-2 (refunds, all of dev, read-only)" ;;
      3) what="reconciliation-3 (refunds per center ≤ cancelled visits, all of dev, read-only)" ;;
      4) what="reconciliation-4 (visit and order states, all of dev, read-only)" ;;
      5) what="reconciliation-5 (stale active visits, all of dev, read-only)" ;;
    esac
    line="$(grep -m 1 -E "^r$part\|" "$TMP/reconcile05.out")"
    if ! [[ "$line" =~ ^r$part\|([0-9]+)\|([0-9]+)$ ]]; then
      say "$what: no usable result FAIL"
      R05_FAILS=$((R05_FAILS + 1))
      continue
    fi
    m="${BASH_REMATCH[1]}"; t="${BASH_REMATCH[2]}"
    case "$part" in
      2) if [ "$m" -eq 0 ]; then say "$what: 0 mismatches over $t refunds PASS"
         else say "$what: $m mismatches over $t refunds FAIL"; R05_FAILS=$((R05_FAILS + 1)); fi ;;
      3) if [ "$m" -eq 0 ]; then say "$what: 0 centers over the limit of $t PASS"
         else say "$what: $m centers over the limit of $t FAIL"; R05_FAILS=$((R05_FAILS + 1)); fi ;;
      4) if [ "$m" -eq 0 ]; then say "$what: 0 mismatches over $t visits PASS"
         else say "$what: $m mismatches over $t visits FAIL"; R05_FAILS=$((R05_FAILS + 1)); fi ;;
      5) if [ "$m" -ne 0 ]; then say "$what: $m past grace ($t within grace) FAIL"; R05_FAILS=$((R05_FAILS + 1))
         elif [ "$t" -ne 0 ]; then say "$what: 0 past grace, $t within grace (job not due yet) PASS"
         else say "$what: 0 stale PASS"; fi ;;
    esac
  done
}

# ---------------------------------------------------------------------------------------------------------------
# 06 step 6 (AC-15; spec NFR Performance T15/T16; plan R-3: T16 through db_gate exactly as T10, T15 single-shot)

# tv_board_http_time: T15, 20 × the TV's board request as anon (D-60): POST rpc/tv_board with the anon key as apikey
# only (no Authorization, no sign-in, no x-region), body {"p_center_slug":"vol-a"}; every reply 200 and a JSON array.
tv_board_http_time() {
  local label="tv_board anon read" n res bad p m code
  local -a statuses
  : > "$TMP/T15.samples"
  for n in $(seq 1 "$TV_READ_HTTP_RUNS"); do
    res="$(curl -sS -o "$TMP/T15.$n.json" -w '%{http_code} %{time_total}' -X POST \
      "$API/rest/v1/rpc/tv_board?select=token_no,kind,state" \
      -H "apikey: $SUPABASE_ANON_KEY" -H 'Content-Type: application/json' -H 'Accept: application/json' \
      --data-binary '{"p_center_slug":"vol-a"}' 2>/dev/null)"
    statuses[n]="${res%% *}"
    awk -v s="${res##* }" 'BEGIN { printf "%.1f\n", s * 1000 }' >> "$TMP/T15.samples"
  done
  # The first reply (1-based) whose body is not a JSON array, 0 when all are.
  bad="$(node -e '
    const fs = require("fs");
    const [dir, n] = process.argv.slice(1);
    for (let i = 1; i <= Number(n); i++) {
      let ok = false;
      try { ok = Array.isArray(JSON.parse(fs.readFileSync(`${dir}/T15.${i}.json`, "utf8"))); } catch { ok = false; }
      if (!ok) { console.log(i); process.exit(0); }
    }
    console.log(0);
  ' "$TMP" "$TV_READ_HTTP_RUNS" 2>/dev/null)"
  [[ "$bad" =~ ^[0-9]+$ ]] || bad=1
  for n in $(seq 1 "$TV_READ_HTTP_RUNS"); do
    if [ "${statuses[n]:-}" != 200 ]; then
      code="$(body_code "$TMP/T15.$n.json")"
      say "T15 $label: call $n: HTTP ${statuses[n]:-none}${code:+ $code}; want 200 and a JSON array FAIL"
      return 1
    fi
    if [ "$n" = "$bad" ]; then
      say "T15 $label: call $n: HTTP 200 but the body is not a JSON array; want 200 and a JSON array FAIL"
      return 1
    fi
  done
  p="$(p95 < "$TMP/T15.samples")"
  m="$(median < "$TMP/T15.samples")"
  if within "$p" "$TV_READ_HTTP_P95_LIMIT_MS"; then
    say "T15 $label: p95 $p ms, median $m ms over $TV_READ_HTTP_RUNS calls (limit $TV_READ_HTTP_P95_LIMIT_MS ms) PASS"
    return 0
  fi
  say "T15 $label: p95 $p ms, median $m ms over $TV_READ_HTTP_RUNS calls (limit $TV_READ_HTTP_P95_LIMIT_MS ms) FAIL"
  return 1
}

# tv_board_db_time: T16. One transaction as owner per measurement: T10's 150-visit queue (check-ins of members
# 0032–0181 at vol-a, then queue_build_sql: 30 preparing + 20 ready teas with synthetic owners, 25 completed),
# the `t16|<active visits>` line, then 3 warm-ups + 30 EXPLAIN ANALYZE of tv_board('vol-a') as anon (no claims); the
# single rollback comes last. A confirm-on-breach re-measure rebuilds the queue in a fresh transaction.
tv_board_db_time() {
  db_gate T16 "tv_board (anon, $T16_VISITS-visit queue, rolled back)" "$TV_DB_P95_LIMIT_MS" tv_board_db_measure
}

tv_board_db_measure() {
  local label="tv_board (anon, $T16_VISITS-visit queue, rolled back)" admin n phones='' line k
  admin="$(admin_sub)"
  if [ -z "$admin" ]; then measure_fail T16 "T16 $label: probe admin sign-in has no user id FAIL"; return 1; fi
  for n in $(seq 32 $((32 + T16_VISITS - 1))); do
    phones="${phones:+$phones, }'+91900002$(printf '%04d' $((n - 1)))'"
  done
  {
    echo 'begin;'
    printf "select set_config('wp.temp', %s, true), set_config('wp.shake', %s, true), set_config('wp.admin', :'admin', true) \\\\g /dev/null\n" \
      "$(menu_id_sql tea_temperature)" "$(menu_id_sql shake)"
    cat <<SQL
do \$wp\$
declare
  p text;
  r jsonb;
  ids text[] := '{}';
begin
  foreach p in array array[$phones] loop
    r := public.member_check_in(
           (select m.user_id from public.center_memberships m join public.centers c on c.id = m.center_id
             where c.slug = 'vol-a' and m.phone_e164 = p),
           gen_random_uuid(), repeat('0', 64), 'vol-a', null, true,
           nullif(current_setting('wp.temp'), '')::uuid, nullif(current_setting('wp.shake'), '')::uuid, null);
    ids := array_append(ids, r ->> 'visitId');
  end loop;
  perform set_config('wp.t16', array_to_string(ids, ','), true);
end
\$wp\$;
$(queue_build_sql wp.t16)
select 't16|' || count(*) filter (where v.status = 'active')
  from public.visits v
 where v.id = any (string_to_array(nullif(current_setting('wp.t16'), ''), ',')::uuid[]);
SQL
    for n in $(seq 1 $((WARMUPS + DB_RUNS))); do
      echo 'set local role anon;'
      echo "explain (analyze, format json) select * from public.tv_board('vol-a');"
      echo 'reset role;'
    done
    echo 'rollback;'
  } > "$TMP/T16.sql"
  run_psql T16 "$TMP/T16.sql" -v "admin=$admin"
  line="$(grep -m 1 -E '^t16\|' "$TMP/T16.out" | tr -cd '0-9t|')"
  if [ "$line" != "t16|$T16_VISITS" ]; then
    measure_fail T16 "T16 $label: queue not built: want t16|$T16_VISITS, got ${line:-no line} FAIL"
    return 1
  fi
  if ! grep -oE '"Execution Time":[[:space:]]*[0-9.]+' "$TMP/T16.out" | awk '{ print $NF }' \
      | drop_warmups "$DB_RUNS" > "$TMP/T16.samples"; then
    k="$(grep -oE '"Execution Time":[[:space:]]*[0-9.]+' "$TMP/T16.out" | wc -l | tr -cd '0-9')"
    measure_fail T16 "T16 $label: expected $((WARMUPS + DB_RUNS)) EXPLAIN results, got ${k:-0} FAIL"
    return 1
  fi
  distribution T16 "$TV_DB_P95_LIMIT_MS" < "$TMP/T16.samples"
  p95 < "$TMP/T16.samples"
}

# ---------------------------------------------------------------------------------------------------------------
# 07 A12 (AC-15; spec NFR Performance T17 + Reconciliation part 6, Test strategy §7; plan A12, A-R6; D-62 + T17)

# t17_cursor_row <n>: the q3 cursor depth (A-R6, data-derived): row min(T17_CURSOR_MAX_ROW, floor(n / 2)) of q1's
# order. Exit 1 when n is not a whole number.
t17_cursor_row() {
  local n="$1" k
  [[ "$n" =~ ^[0-9]+$ ]] || return 1
  k=$((10#$n / 2))
  [ "$k" -gt "$T17_CURSOR_MAX_ROW" ] && k="$T17_CURSOR_MAX_ROW"
  echo "$k"
}

# t17_where <q>: the predicate of query <q> on public.console_audit_events (psql variables vol_a, t17_ts, t17_id).
t17_where() {
  case "$1" in
    q1) echo "center_id = :'vol_a'" ;;
    q2) echo "center_id = :'vol_a' and category = 'role' and occurred_at >= now() - interval '30 days'" ;;
    q3a) echo "center_id = :'vol_a' and occurred_at = :'t17_ts' and id < :'t17_id'" ;;
    q3b) echo "center_id = :'vol_a' and occurred_at < :'t17_ts'" ;;
    *) return 1 ;;
  esac
}

# t17_label <q> <rows> <cursor row>: the db_gate label of query <q> (timing.txt: `T17 <q> <label>: db p95 …`).
t17_label() {
  case "$1" in
    q1) echo "console_audit_events first page (probe admin, vol-a, $2 rows)" ;;
    q2) echo "console_audit_events category role, 30 days (probe admin, vol-a, $2 rows)" ;;
    q3a) echo "console_audit_events deep page ties at row $3 (probe admin, vol-a, $2 rows)" ;;
    q3b) echo "console_audit_events deep page older than row $3 (probe admin, vol-a, $2 rows)" ;;
  esac
}

# t17_plan_report <q> <EXPLAIN output file>: `Index Cond <cond>` (+ `; Rows Removed by Filter <n>` for q3a). <cond> = the
# first "Index Cond" in the file whose text holds occurred_at, as is (`none` if absent); <n> = the first "Rows Removed
# by Filter" after it (anywhere when there is no such cond), 0 if absent. Reported, never gated.
t17_plan_report() {
  local q="$1" file="$2" ln cond=none removed
  ln="$(grep -n '"Index Cond":' "$file" 2>/dev/null | grep -m 1 'occurred_at' | cut -d: -f1)"
  if [[ "$ln" =~ ^[0-9]+$ ]]; then
    cond="$(sed -n "${ln}p" "$file" | sed -E 's/^[^"]*"Index Cond":[[:space:]]*"(.*)",?[[:space:]]*$/\1/' | tr -d '[:cntrl:]')"
    [ -n "$cond" ] || cond=none
  else
    ln=1
  fi
  removed="$(tail -n +"$ln" "$file" 2>/dev/null | grep -m 1 -oE '"Rows Removed by Filter":[[:space:]]*[0-9]+' | grep -oE '[0-9]+$')"
  if [ "$q" = q3a ]; then echo "Index Cond $cond; Rows Removed by Filter ${removed:-0}"; else echo "Index Cond $cond"; fi
}

# audit_read_time: T17 (sets T17_FAILS = gates failed). Read-only throughout; uses vol_a from full() and the probe
# admin's sign-in. Steps: T17count → T17cursor → T17rows → T17q1, T17q2, T17q3a, T17q3b (each through db_gate).
audit_read_time() {
  local line n k q r claims
  local tsre='^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?[+-][0-9]{2}(:[0-9]{2})?$'
  local idre='^[0-9]+$'  # audit_events.id is a bigint (07 T17 fix)
  local -A rows=()
  T17_FAILS=0
  T17_CUR_TS='' T17_CUR_ID=''

  # Vacuity first (A-R6): the number of audit rows at vol-a, as owner, read-only.
  cat > "$TMP/T17count.sql" <<'SQL'
start transaction read only;
select 't17n|' || count(*) from public.audit_events a where a.center_id = :'vol_a';
rollback;
SQL
  run_psql T17count "$TMP/T17count.sql" -v "vol_a=$vol_a"
  line="$(grep -m 1 -E '^t17n\|[0-9]+$' "$TMP/T17count.out")"
  if [ -z "$line" ]; then
    say "T17 console_audit_events: no usable audit row count at vol-a, want ≥ $T17_MIN_AUDIT_ROWS (vacuous) FAIL"
    T17_FAILS=1
    return 0
  fi
  n="$((10#${line#t17n|}))"
  if [ "$n" -lt "$T17_MIN_AUDIT_ROWS" ]; then
    say "T17 console_audit_events: $n audit rows at vol-a, want ≥ $T17_MIN_AUDIT_ROWS (vacuous) FAIL"
    T17_FAILS=1
    return 0
  fi

  # The q3 cursor: row k of q1's order (vol-a, occurred_at desc, id desc), read-only, in UTC with full microseconds.
  k="$(t17_cursor_row "$n")"
  cat > "$TMP/T17cursor.sql" <<'SQL'
start transaction read only;
set local timezone = 'UTC';
select 't17cursor|' || a.occurred_at::text || '|' || a.id::text
  from public.audit_events a
 where a.center_id = :'vol_a'
 order by a.occurred_at desc, a.id desc
 offset (:t17_row - 1) limit 1;
rollback;
SQL
  run_psql T17cursor "$TMP/T17cursor.sql" -v "vol_a=$vol_a" -v "t17_row=$k"
  line="$(grep -m 1 -E '^t17cursor\|' "$TMP/T17cursor.out")"
  IFS='|' read -r _ T17_CUR_TS T17_CUR_ID <<< "$line"
  if [[ "${T17_CUR_TS:-}" =~ $tsre && "${T17_CUR_ID:-}" =~ $idre ]]; then
    say "T17 cursor (reported): $n audit rows at vol-a; q3 cursor = row $k of q1's order"
  else
    say "T17 q3 cursor: no usable cursor at row $k of q1's order (q3a, q3b not measured) FAIL"
    T17_FAILS=$((T17_FAILS + 1))
    T17_CUR_TS='' T17_CUR_ID=''
  fi

  # Rows each query returns, as the probe admin (not vacuous: q1 ≥ 1 row, q3a + q3b ≥ 1 row).
  claims="$(cat "$TMP/admin.claims")"
  case "$claims" in *'$wpclaims$'*) say "T17 console_audit_events: probe admin claims cannot be quoted FAIL"; T17_FAILS=$((T17_FAILS + 1)); return 0 ;; esac
  {
    echo 'start transaction read only;'
    printf 'select set_config(%s, $wpclaims$%s$wpclaims$, true) \\g /dev/null\n' "'request.jwt.claims'" "$claims"
    echo 'set local role authenticated;'
    for q in $T17_QUERIES; do
      case "$q" in q3*) [ -n "$T17_CUR_TS" ] || continue ;; esac
      printf "select 't17|%s|' || count(*) from (select 1 from public.console_audit_events where %s order by occurred_at desc, id desc limit 51) x;\n" \
        "$q" "$(t17_where "$q")"
    done
    echo 'rollback;'
  } > "$TMP/T17rows.sql"
  if [ -n "$T17_CUR_TS" ]; then
    run_psql T17rows "$TMP/T17rows.sql" -v "vol_a=$vol_a" -v "t17_ts=$T17_CUR_TS" -v "t17_id=$T17_CUR_ID"
  else
    run_psql T17rows "$TMP/T17rows.sql" -v "vol_a=$vol_a"
  fi
  for q in $T17_QUERIES; do
    line="$(grep -m 1 -E "^t17\\|$q\\|" "$TMP/T17rows.out")"
    r="${line#t17|$q|}"
    if [[ "$r" =~ ^[0-9]+$ ]]; then rows[$q]="$((10#$r))"; else rows[$q]=''; fi
  done

  # q1: never vacuous.
  if [ -z "${rows[q1]}" ] || [ "${rows[q1]}" -eq 0 ]; then
    say "T17 q1 $(t17_label q1 0): vacuous (want ≥ 1 row) FAIL"
    T17_FAILS=$((T17_FAILS + 1))
  else
    audit_read_gate q1 "${rows[q1]}" "$k" || T17_FAILS=$((T17_FAILS + 1))
  fi
  # q2: 0 rows is normal (rare category).
  if [ -z "${rows[q2]}" ]; then
    say "T17 q2 console_audit_events category role, 30 days (probe admin, vol-a): no usable row count FAIL"
    T17_FAILS=$((T17_FAILS + 1))
  else
    audit_read_gate q2 "${rows[q2]}" "$k" || T17_FAILS=$((T17_FAILS + 1))
  fi
  [ -n "$T17_CUR_TS" ] || return 0
  # q3a + q3b: together at least one row (on dev every vol-a row shares one occurred_at, so q3b alone may be 0).
  for q in q3a q3b; do
    if [ -z "${rows[$q]}" ]; then
      say "T17 $q console_audit_events deep page at row $k (probe admin, vol-a): no usable row count FAIL"
      T17_FAILS=$((T17_FAILS + 1))
    elif [ "$q" = q3a ] && [ -n "${rows[q3b]}" ] && [ "$((rows[q3a] + rows[q3b]))" -eq 0 ]; then
      say "T17 q3a $(t17_label q3a 0 "$k"): vacuous (q3a + q3b together 0 rows; want ≥ 1 row) FAIL"
      T17_FAILS=$((T17_FAILS + 1))
    else
      audit_read_gate "$q" "${rows[$q]}" "$k" || T17_FAILS=$((T17_FAILS + 1))
      say "T17 $q plan (reported, not gated): $(t17_plan_report "$q" "$TMP/T17$q.out")"
    fi
  done
  return 0
}

# audit_read_gate <q> <rows> <cursor row>: one T17 query through db_gate (gate `T17 <q>`, confirm-on-breach).
audit_read_gate() {
  T17_Q="$1" T17_LABEL="$(t17_label "$1" "$2" "$3")"
  db_gate "T17 $1" "$T17_LABEL" "$AUDIT_DB_P95_LIMIT_MS" audit_read_measure
}

# audit_read_measure: one measurement of $T17_Q (psql step T17<q>): 3 warm-ups + 30 × (read-only transaction, probe
# admin claims, `set local role authenticated`, EXPLAIN ANALYZE, rollback). Prints the distribution, then the p95.
audit_read_measure() {
  local q="$T17_Q" step="T17$T17_Q" gate="T17 $T17_Q" claims i k
  claims="$(cat "$TMP/admin.claims")"
  case "$claims" in *'$wpclaims$'*) measure_fail "$gate" "$gate $T17_LABEL: claims cannot be quoted FAIL"; return 1 ;; esac
  {
    for i in $(seq 1 $((WARMUPS + DB_RUNS))); do
      echo 'begin transaction read only;'
      printf 'select set_config(%s, $wpclaims$%s$wpclaims$, true) \\g /dev/null\n' "'request.jwt.claims'" "$claims"
      echo 'set local role authenticated;'
      printf 'explain (analyze, format json) select * from public.console_audit_events where %s order by occurred_at desc, id desc limit 51;\n' \
        "$(t17_where "$q")"
      echo 'rollback;'
    done
  } > "$TMP/$step.sql"
  case "$q" in
    q3a) run_psql "$step" "$TMP/$step.sql" -v "vol_a=$vol_a" -v "t17_ts=$T17_CUR_TS" -v "t17_id=$T17_CUR_ID" ;;
    q3b) run_psql "$step" "$TMP/$step.sql" -v "vol_a=$vol_a" -v "t17_ts=$T17_CUR_TS" ;;
    *) run_psql "$step" "$TMP/$step.sql" -v "vol_a=$vol_a" ;;
  esac
  if ! grep -oE '"Execution Time":[[:space:]]*[0-9.]+' "$TMP/$step.out" | awk '{ print $NF }' \
      | drop_warmups "$DB_RUNS" > "$TMP/$step.samples"; then
    k="$(grep -oE '"Execution Time":[[:space:]]*[0-9.]+' "$TMP/$step.out" | wc -l | tr -cd '0-9')"
    measure_fail "$gate" "$gate $T17_LABEL: expected $((WARMUPS + DB_RUNS)) EXPLAIN results, got ${k:-0} FAIL"
    return 1
  fi
  distribution "$gate" "$AUDIT_DB_P95_LIMIT_MS" < "$TMP/$step.samples"
  p95 < "$TMP/$step.samples"
}

# r07_line <part> <psql line>: the timing.txt line of reconciliation part <part> (6a–6d) from its `r<part>|<m>|<t>`
# line; exit 0 when it passes (m = 0), 1 when m > 0 or the line is missing or garbled (`… no usable result FAIL`).
r07_line() {
  local part="$1" line="$2" what m t
  case "$part" in
    6a) what="reconciliation-6a (adjustments: range, notes, audit; all of dev, read-only)" ;;
    6b) what="reconciliation-6b (visit-linked adjustments; all of dev, read-only)" ;;
    6c) what="reconciliation-6c (≤ 1 refund or adjustment per visit; all of dev, read-only)" ;;
    6d) what="reconciliation-6d (refunds + visit-linked adjustments per center ≤ visits; all of dev, read-only)" ;;
    *) return 1 ;;
  esac
  if ! [[ "$line" =~ ^r$part\|([0-9]+)\|([0-9]+)$ ]]; then
    echo "$what: no usable result FAIL"
    return 1
  fi
  m="$((10#${BASH_REMATCH[1]}))"; t="$((10#${BASH_REMATCH[2]}))"
  local v=PASS rc=0
  [ "$m" -eq 0 ] || { v=FAIL; rc=1; }
  case "$part" in
    6a) echo "$what: $m mismatches over $t adjustments $v" ;;
    6b) echo "$what: $m mismatches over $t visit-linked adjustments $v" ;;
    6c) echo "$what: $m visits over the limit of $t $v" ;;
    6d) echo "$what: $m centers over the limit of $t $v" ;;
  esac
  return "$rc"
}

# reconcile07: reconciliation part 6 over every center of the target (read-only transaction), the spec NFR 6a–6d
# text (= PART56_SQL part 6 in supabase/tests/functions/admin-sql-concurrency.test.ts, without its center filter;
# 6d per center). Prints only counts. Sets R07_FAILS to the number of failing parts.
reconcile07() {
  local part line
  R07_FAILS=0
  cat > "$TMP/reconcile07.sql" <<'SQL'
start transaction read only;
-- 6a: every adjustment is in ±1…100 and not 0, with a notes row (reason, actor_role center_admin or platform_admin,
-- actor_id other than the member) and a credit.adjusted audit row naming the entry.
-- 6b: every visit-linked adjustment is +1 on a completed or cancelled visit of the same membership with its −1 debit.
with adj as (
    select e.id, e.user_id, e.membership_id, e.quantity, e.visit_id
      from public.credit_ledger e where e.entry_type = 'adjustment')
select 'r6a|' || (select count(*) from adj e
      where e.quantity not between -100 and 100 or e.quantity = 0
         or not exists (select 1 from public.credit_ledger_notes n
                         where n.entry_id = e.id and n.reason is not null
                           and n.actor_role in ('center_admin', 'platform_admin') and n.actor_id <> e.user_id)
         or not exists (select 1 from public.audit_events a
                         where a.object_type = 'ledger_entry' and a.object_id = e.id and a.action = 'credit.adjusted'))
       || '|' || (select count(*) from adj)
union all
select 'r6b|' || (select count(*) from adj e
      where e.visit_id is not null
        and (e.quantity <> 1 or not exists (
              select 1 from public.visits v
               where v.id = e.visit_id and v.membership_id = e.membership_id and v.status in ('completed', 'cancelled')
                 and exists (select 1 from public.credit_ledger d
                              where d.entry_type = 'debit' and d.quantity = -1 and d.visit_id = v.id
                                and d.membership_id = e.membership_id))))
       || '|' || (select count(*) from adj where visit_id is not null);
-- 6c: per visit, count(refund) + count(adjustment) ≤ 1 (visits over the limit | visits with exactly one).
select 'r6c|' || count(*) filter (where x.n > 1) || '|' || count(*) filter (where x.n = 1)
  from (select e.visit_id, count(*) as n from public.credit_ledger e
         where e.visit_id is not null and e.entry_type in ('refund', 'adjustment')
         group by e.visit_id) x;
-- 6d: per center, count(refund) + count(visit-linked adjustment) ≤ count(member visits) (centers over | centers;
-- 07-B B-4 (a): guest visits take no credit-back, so they no longer loosen the limit).
select 'r6d|' || count(*) filter (where coalesce(cb.n, 0) > coalesce(vv.n, 0)) || '|' || count(*)
  from public.centers c
  left join (select e.center_id, count(*) as n from public.credit_ledger e
              where e.entry_type = 'refund' or (e.entry_type = 'adjustment' and e.visit_id is not null)
              group by e.center_id) cb on cb.center_id = c.id
  left join (select v.center_id, count(*) as n from public.visits v where v.kind = 'member' group by v.center_id) vv on vv.center_id = c.id;
rollback;
SQL
  run_psql reconcile07 "$TMP/reconcile07.sql"
  for part in 6a 6b 6c 6d; do
    line="$(grep -m 1 -E "^r$part\\|" "$TMP/reconcile07.out")"
    say "$(r07_line "$part" "$line")" || true
    r07_line "$part" "$line" >/dev/null || R07_FAILS=$((R07_FAILS + 1))
  done
}

# rg_line <part> <psql line>: the timing.txt line of reconciliation part <part> (7a–7c) from its `r<part>|<m>|<n>` line;
# exit 0 when it passes (m = 0), 1 when m > 0 or the line is missing or garbled (`… no usable result FAIL`).
rg_line() {
  local part="$1" line="$2" what m n
  case "$part" in
    7a) what="reconciliation-7a (guest visits: no ledger row; all of dev, read-only)" ;;
    7b) what="reconciliation-7b (one tea + one shake, null user, the visit's center)" ;;
    7c) what="reconciliation-7c (one visit.guest_created row per guest visit, token matches; none orphaned)" ;;
    *) return 1 ;;
  esac
  if ! [[ "$line" =~ ^r$part\|([0-9]+)\|([0-9]+)$ ]]; then
    echo "$what: no usable result FAIL"
    return 1
  fi
  m="$((10#${BASH_REMATCH[1]}))"; n="$((10#${BASH_REMATCH[2]}))"
  if [ "$m" -eq 0 ]; then
    echo "$what: 0 mismatches over $n guest visits PASS"
    return 0
  fi
  echo "$what: $m mismatches over $n guest visits FAIL"
  return 1
}

# reconcile_guest: reconciliation part 7 (07-B, AC-B11; spec-07b NFR Reconciliation, Test strategy §7) over every
# center of the target (read-only transaction, after reconcile07). The inner text is B6's canonical PART7_SQL
# (supabase/tests/functions/admin-sql-concurrency.test.ts) verbatim, minus the lines carrying its one-center
# predicate (N-5: all of dev here); the outer select only turns its one row (r7a, r7b, r7c, guests) into the lines
# `r7a|<m>|<guest visits>`, `r7b|…`, `r7c|…`. Prints only counts. Step name `reconcile_guest`, never `reconcile07b`
# (that would match VOLUME_SHARD_RE in scripts/tests/run.sh). Sets RG_FAILS to the number of failing sub-parts.
reconcile_guest() {
  local part line
  RG_FAILS=0
  cat > "$TMP/reconcile_guest.sql" <<'SQL'
start transaction read only;
with p as (
with g as (
  select v.id, v.center_id, v.token_no
    from public.visits v
   where v.kind = 'guest'
), gc as (
  select a.object_type, a.object_id, a.after ->> 'token_no' as token_no
    from public.audit_events a
   where a.action = 'visit.guest_created'
)
select (select count(*) from g
         where exists (select 1 from public.credit_ledger e where e.visit_id = g.id))::int as r7a,
       (select count(*) from g
         where (select count(*) from public.orders o where o.visit_id = g.id and o.kind = 'tea') <> 1
            or (select count(*) from public.orders o where o.visit_id = g.id and o.kind = 'shake') <> 1
            or exists (select 1 from public.orders o
                        where o.visit_id = g.id and (o.user_id is not null or o.center_id <> g.center_id)))::int as r7b,
       ((select count(*) from g
          where (select count(*) from gc where gc.object_type = 'visit' and gc.object_id = g.id) <> 1
             or (select count(*) from gc where gc.object_type = 'visit' and gc.object_id = g.id
                                           and gc.token_no = g.token_no::text) <> 1)
      + (select count(*) from gc
          where gc.object_type <> 'visit'
             or not exists (select 1 from public.visits v where v.id = gc.object_id and v.kind = 'guest')))::int as r7c,
       (select count(*) from g)::int as guests
)
select x.line
  from p
  cross join lateral (values (1, 'r7a|' || p.r7a || '|' || p.guests),
                             (2, 'r7b|' || p.r7b || '|' || p.guests),
                             (3, 'r7c|' || p.r7c || '|' || p.guests)) as x(n, line)
 order by x.n;
rollback;
SQL
  run_psql reconcile_guest "$TMP/reconcile_guest.sql"
  for part in 7a 7b 7c; do
    line="$(grep -m 1 -E "^r$part\\|" "$TMP/reconcile_guest.out")"
    say "$(rg_line "$part" "$line")" || true
    rg_line "$part" "$line" >/dev/null || RG_FAILS=$((RG_FAILS + 1))
  done
}

# r11_line <part> <psql line>: the timing.txt line of reconciliation part <part> (8a–8e) from its `r<part>|<m>|<n>`
# line; exit 0 when it passes (m = 0), 1 when m > 0 or the line is missing or garbled (`… no usable result FAIL`).
r11_line() {
  local part="$1" line="$2" what unit m n
  case "$part" in
    8a) what="reconciliation-8a (one open order per owner; all of dev, read-only)"; unit="open orders" ;;
    8b) what="reconciliation-8b (every preparing/ready order has an owner)"; unit="open orders" ;;
    8c) what="reconciliation-8c (FIFO at start, 2 s tolerance)"; unit="started orders" ;;
    8d) what="reconciliation-8d (owner-served: preparing_at <= ready_at <= served_at)"; unit="served orders" ;;
    8e) what="reconciliation-8e (takeovers: two different owners, state preparing or ready)"; unit="takeovers" ;;
    *) return 1 ;;
  esac
  if ! [[ "$line" =~ ^r$part\|([0-9]+)\|([0-9]+)$ ]]; then
    echo "$what: no usable result FAIL"
    return 1
  fi
  m="$((10#${BASH_REMATCH[1]}))"; n="$((10#${BASH_REMATCH[2]}))"
  if [ "$m" -eq 0 ]; then
    echo "$what: 0 mismatches over $n $unit PASS"
    return 0
  fi
  echo "$what: $m mismatches over $n $unit FAIL"
  return 1
}

# reconcile11: reconciliation part 8 (11 A10, AC-27; spec Data model → Reconciliation part 8, Test strategy §4) over
# every center of the target (read-only transaction, after reconcile_guest). The inner text is tester A's canonical
# PART8_SQL (supabase/tests/functions/queue-workflow-concurrency.test.ts) verbatim, minus the lines carrying its
# one-centre predicate (all of dev here); the outer select only turns its one row into the lines
# `r8a|<m>|<open orders>`, `r8b|<m>|<open orders>`, `r8c|<m>|<started orders>`, `r8d|<m>|<served orders>`,
# `r8e|<m>|<takeovers>`. 8c tolerates an enqueue still committing for 2 s (spec Risk 3). Prints only counts. Sets
# R11_FAILS to the number of failing sub-parts (a missing or garbled line fails).
reconcile11() {
  local part line
  R11_FAILS=0
  cat > "$TMP/reconcile11.sql" <<'SQL'
start transaction read only;
with p as (
with s as (
  select o.id, o.center_id, o.kind, o.queued_at, o.preparing_at, v.token_no, v.service_day
    from public.orders o
    join public.visits v on v.id = o.visit_id
   where exists (select 1 from public.audit_events a
                  where a.object_type = 'order' and a.object_id = o.id
                    and a.action = 'order.advanced' and a.after ->> 'state' = 'preparing'
                    and a.after ? 'owner_id')
), op as (
  select o.id, o.owner_id
    from public.orders o
   where o.state in ('preparing', 'ready')
), sv as (
  select a.object_type, a.object_id
    from public.audit_events a
   where a.action = 'order.advanced' and a.after ->> 'state' = 'served' and a.after ? 'owner_id'
), tk as (
  select a.before, a.after
    from public.audit_events a
   where a.action = 'order.taken_over'
)
select (select count(*) from (select op.owner_id from op where op.owner_id is not null
                                group by op.owner_id having count(*) > 1) x)::int as r8a,
       (select count(*) from op where op.owner_id is null)::int as r8b,
       (select count(*) from s o
          join public.orders p on p.center_id = o.center_id and p.kind = o.kind and p.id <> o.id
          join public.visits pv on pv.id = p.visit_id and pv.service_day = o.service_day
         where (p.queued_at, pv.token_no) < (o.queued_at, o.token_no)
           and p.queued_at <= o.preparing_at - interval '2 seconds'
           and coalesce(p.preparing_at, p.cancelled_at, 'infinity') > o.preparing_at)::int as r8c,
       (select count(*) from sv
         where not exists (select 1 from public.orders o
                            where sv.object_type = 'order' and o.id = sv.object_id
                              and o.preparing_at <= o.ready_at and o.ready_at <= o.served_at))::int as r8d,
       (select count(*) from tk
         where not coalesce(tk.before ->> 'owner_id' is not null and tk.after ->> 'owner_id' is not null
                            and tk.before ->> 'owner_id' <> tk.after ->> 'owner_id'
                            and tk.after ->> 'state' in ('preparing', 'ready'), false))::int as r8e,
       (select count(*) from op)::int as open_orders,
       (select count(*) from s)::int as started,
       (select count(*) from sv)::int as served,
       (select count(*) from tk)::int as takeovers
)
select x.line
  from p
  cross join lateral (values (1, 'r8a|' || p.r8a || '|' || p.open_orders),
                             (2, 'r8b|' || p.r8b || '|' || p.open_orders),
                             (3, 'r8c|' || p.r8c || '|' || p.started),
                             (4, 'r8d|' || p.r8d || '|' || p.served),
                             (5, 'r8e|' || p.r8e || '|' || p.takeovers)) as x(n, line)
 order by x.n;
rollback;
SQL
  run_psql reconcile11 "$TMP/reconcile11.sql"
  for part in 8a 8b 8c 8d 8e; do
    line="$(grep -m 1 -E "^r$part\\|" "$TMP/reconcile11.out")"
    say "$(r11_line "$part" "$line")" || true
    r11_line "$part" "$line" >/dev/null || R11_FAILS=$((R11_FAILS + 1))
  done
}

# 11 A10 self-test (called from self_test; dynamic scope: uses its `eq`, sets its `fail`). Pins the T10 fixture
# (30 preparing + 20 ready + 25 completed of 150), the T11/T12 constants and the part 8 line parsing (8a–8e). No
# connection.
queue_workflow_self_test() {
  local got rc f
  echo "# self-test verdict (11 A10, AC-27/AC-28): T10 fixture t10|150|30|20|25, T11 queue_start_order 30 calls, T12 step 20 calls; reconcile11 8a–8e parsed, 0 → PASS, nonzero → FAIL, missing or garbled → no usable result FAIL"
  eq 'T10 fixture 150 visits: 30 preparing + 20 ready (synthetic owners) + 25 completed' '150 30 20 25' "$T10_VISITS $T10_PREPARING $T10_READY $T10_COMPLETED"
  eq 'T10 fixture fits in 150 visits (75 teas started, 75 queued)' yes "$([ $((T10_PREPARING + T10_READY + T10_COMPLETED)) -le "$T10_VISITS" ] && echo yes || echo no)"
  eq 'T11 queue_start_order: limit 50 ms, 30 calls' '50 30' "$QUEUE_DB_P95_LIMIT_MS $QUEUE_START_DB_RUNS"
  got="$(r11_line 8a 'r8a|0|3')"; rc=$?
  eq 'reconcile11 8a clean → PASS' 'rc=0 reconciliation-8a (one open order per owner; all of dev, read-only): 0 mismatches over 3 open orders PASS' "rc=$rc $got"
  got="$(r11_line 8b 'r8b|2|3')"; rc=$?
  eq 'reconcile11 8b 2 mismatches → FAIL' 'rc=1 reconciliation-8b (every preparing/ready order has an owner): 2 mismatches over 3 open orders FAIL' "rc=$rc $got"
  got="$(r11_line 8c 'r8c|1|5')"; rc=$?
  eq 'reconcile11 8c 1 skipped order → FAIL' 'rc=1 reconciliation-8c (FIFO at start, 2 s tolerance): 1 mismatches over 5 started orders FAIL' "rc=$rc $got"
  got="$(r11_line 8d 'r8d|0|4')"; rc=$?
  eq 'reconcile11 8d clean → PASS' 'rc=0 reconciliation-8d (owner-served: preparing_at <= ready_at <= served_at): 0 mismatches over 4 served orders PASS' "rc=$rc $got"
  got="$(r11_line 8e 'r8e|01|01')"; rc=$?
  eq 'reconcile11 8e leading zeros read as decimal' 'rc=1 reconciliation-8e (takeovers: two different owners, state preparing or ready): 1 mismatches over 1 takeovers FAIL' "rc=$rc $got"
  for f in '8a:' '8b:r8b|x|y' '8c:r8c|-1|5' '8d:r8d|0' '8e:r8e|0|1|2' '8e:r8d|0|4'; do
    got="$(r11_line "${f%%:*}" "${f#*:}")"; rc=$?
    eq "reconcile11 part ${f%%:*} line '${f#*:}' → no usable result FAIL" 'rc=1 yes' "rc=$rc $(grep -q ': no usable result FAIL$' <<<"$got" && echo yes || echo no)"
  done
}

# 07-B B12 self-test (called from self_test; dynamic scope: uses its `eq`, sets its `fail`). Pins the part 7 line
# parsing (7a–7c). No connection.
reconcile_guest_self_test() {
  local got rc f
  echo "# self-test verdict (07-B, AC-B11): reconcile_guest 7a–7c parsed, 0 → PASS, nonzero → FAIL, missing or garbled → no usable result FAIL; part 1 member visits only; parts 3 and 6d over member visits (B-4)"
  got="$(rg_line 7a 'r7a|0|2')"; rc=$?
  eq 'reconcile_guest 7a clean → PASS' "rc=0 reconciliation-7a (guest visits: no ledger row; all of dev, read-only): 0 mismatches over 2 guest visits PASS" "rc=$rc $got"
  got="$(rg_line 7b 'r7b|2|5')"; rc=$?
  eq 'reconcile_guest 7b 2 mismatches → FAIL' "rc=1 reconciliation-7b (one tea + one shake, null user, the visit's center): 2 mismatches over 5 guest visits FAIL" "rc=$rc $got"
  got="$(rg_line 7c 'r7c|1|0')"; rc=$?
  eq 'reconcile_guest 7c 1 orphaned row → FAIL' "rc=1 reconciliation-7c (one visit.guest_created row per guest visit, token matches; none orphaned): 1 mismatches over 0 guest visits FAIL" "rc=$rc $got"
  got="$(rg_line 7a 'r7a|007|02')"; rc=$?
  eq 'reconcile_guest 7a leading zeros read as decimal' "rc=1 reconciliation-7a (guest visits: no ledger row; all of dev, read-only): 7 mismatches over 2 guest visits FAIL" "rc=$rc $got"
  for f in '7a:' '7b:r7b|x|y' '7c:r7c|-1|2' '7a:r7a|0' '7b:r7b|0|2|3' '7c:r7b|0|2'; do
    got="$(rg_line "${f%%:*}" "${f#*:}")"; rc=$?
    eq "reconcile_guest part ${f%%:*} line '${f#*:}' → no usable result FAIL" 'rc=1 yes' "rc=$rc $(grep -q ': no usable result FAIL$' <<<"$got" && echo yes || echo no)"
  done
}

# 07 A12 self-test (called from self_test; dynamic scope: uses its `eq`, sets its `fail`). Pins the T17 constants, the
# per-query verdicts, the data-derived cursor row, confirm-on-breach for a T17 query, the plan report and the part-6
# line parsing. No connection.
audit_read_self_test() {
  local q got rc calls td f
  echo "# self-test verdict (07 A12, AC-15): T17 q1, q2, q3a, q3b p95 50.0 ms pass / 50.1 fail, 3 + 30 EXPLAIN each, confirm-on-breach; reconcile07 6a–6d parsed, missing or garbled → FAIL"
  eq 'T17 limit 50 ms, queries q1 q2 q3a q3b, 3 + 30 EXPLAIN each (AC-15)' '50 q1 q2 q3a q3b 3 30' \
    "${AUDIT_DB_P95_LIMIT_MS:-unset} ${T17_QUERIES:-unset} $WARMUPS $DB_RUNS"
  for q in ${T17_QUERIES:-}; do
    got="$(verdict 50.0 "$AUDIT_DB_P95_LIMIT_MS")"; eq "T17 $q p95 50.0 ms → PASS" PASS "$got"
    got="$(verdict 50.1 "$AUDIT_DB_P95_LIMIT_MS")"; eq "T17 $q p95 50.1 ms → FAIL" FAIL "$got"
  done
  eq 'T17 vacuous below 1000 audit rows at vol-a; cursor cap row 25000 (A-R6)' '1000 25000' "${T17_MIN_AUDIT_ROWS:-unset} ${T17_CURSOR_MAX_ROW:-unset}"
  for f in 32000:16000 60000:25000 50001:25000 50000:25000 49999:24999 1000:500 1:0; do
    eq "T17 cursor row for n = ${f%%:*} is min(25000, floor(n/2)) = ${f##*:}" "${f##*:}" "$(t17_cursor_row "${f%%:*}")"
  done
  if t17_cursor_row x >/dev/null; then eq 'T17 cursor row of a non-number fails' 'exit 1' 'exit 0'; else eq 'T17 cursor row of a non-number fails' x x; fi

  td="$(mktemp -d)" || { eq 'T17 self-test temp dir' ok 'mktemp failed'; return; }
  t17_fake_measure() {
    echo "$1" >> "$td/calls"
    echo "T17 q3a samples: fake"
    sed -n "${1}p" "$td/values"
  }
  t17_cob() {
    printf '%s\n' $1 > "$td/values"; : > "$td/calls"
    got="$(confirm_on_breach 'T17 q3a' "$AUDIT_DB_P95_LIMIT_MS" t17_fake_measure 2>/dev/null)"; rc=$?
    calls="$(paste -sd, "$td/calls")"
  }
  t17_cob '50.0'
  eq 'T17 confirm: p95 50.0 = limit → PASS, measured once' 'rc=0 calls=1' "rc=$rc calls=$calls"
  t17_cob '50.1 12.5'
  eq 'T17 confirm: 50.1 then 12.5 → PASS (excused), measured twice' 'rc=0 calls=1,2' "rc=$rc calls=$calls"
  eq 'T17 confirm: excused PASS line' 'T17 q3a confirm-on-breach: p95 50.1 ms, re-measured 12.5 ms (limit 50 ms) PASS' "$(tail -n 1 <<<"$got")"
  t17_cob '50.1 50.1'
  eq 'T17 confirm: both 50.1 → FAIL, measured twice' 'rc=1 calls=1,2' "rc=$rc calls=$calls"
  t17_cob 'fail 12'
  eq 'T17 confirm: a failed first measurement is never re-measured' 'rc=1 calls=1' "rc=$rc calls=$calls"

  printf '%s\n' '  "Index Cond": "(id = a.center_id)",' '  "Index Cond": "((center_id = x) AND (occurred_at = y) AND (id < z))",' \
    '  "Rows Removed by Filter": 7,' '  "Execution Time": 1.000' > "$td/plan"
  eq 'T17 q3a plan: first occurred_at Index Cond, Rows Removed by Filter after it' \
    'Index Cond ((center_id = x) AND (occurred_at = y) AND (id < z)); Rows Removed by Filter 7' "$(t17_plan_report q3a "$td/plan")"
  eq 'T17 q3b plan: Index Cond only' 'Index Cond ((center_id = x) AND (occurred_at = y) AND (id < z))' "$(t17_plan_report q3b "$td/plan")"
  printf '%s\n' '  "Index Cond": "(center_id = x)",' '  "Filter": "(occurred_at < y)",' '  "Execution Time": 1.000' > "$td/plan"
  eq 'T17 q3a plan without an occurred_at Index Cond → none, 0 removed' 'Index Cond none; Rows Removed by Filter 0' "$(t17_plan_report q3a "$td/plan")"
  rm -rf "$td"

  got="$(r07_line 6a 'r6a|0|3')"; rc=$?
  eq 'reconcile07 6a clean → PASS' 'rc=0 reconciliation-6a (adjustments: range, notes, audit; all of dev, read-only): 0 mismatches over 3 adjustments PASS' "rc=$rc $got"
  got="$(r07_line 6b 'r6b|1|1')"; rc=$?
  eq 'reconcile07 6b 1 mismatch → FAIL' 'rc=1 reconciliation-6b (visit-linked adjustments; all of dev, read-only): 1 mismatches over 1 visit-linked adjustments FAIL' "rc=$rc $got"
  got="$(r07_line 6c 'r6c|1|4')"; rc=$?
  eq 'reconcile07 6c 1 visit over → FAIL' 'rc=1 reconciliation-6c (≤ 1 refund or adjustment per visit; all of dev, read-only): 1 visits over the limit of 4 FAIL' "rc=$rc $got"
  got="$(r07_line 6d 'r6d|0|2')"; rc=$?
  eq 'reconcile07 6d clean → PASS' 'rc=0 reconciliation-6d (refunds + visit-linked adjustments per center ≤ visits; all of dev, read-only): 0 centers over the limit of 2 PASS' "rc=$rc $got"
  for f in '6b:' '6c:r6c|x|y' '6d:r6d|-1|2' '6a:r6a|0' '6b:r6b|0|1|2' '6a:r6b|0|1'; do
    got="$(r07_line "${f%%:*}" "${f#*:}")"; rc=$?
    eq "reconcile07 part ${f%%:*} line '${f#*:}' → no usable result FAIL" 'rc=1 yes' "rc=$rc $(grep -q ': no usable result FAIL$' <<<"$got" && echo yes || echo no)"
  done
}

case "${1:-}" in
  ''|--self-test) self_test; exit $? ;;
  --full) full ;;
  *) echo "usage: volume-timing.test.sh [--self-test|--full]" >&2; exit 2 ;;
esac
