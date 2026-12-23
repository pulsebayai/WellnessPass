#!/usr/bin/env bash
# 11 step A7 (11 spec "Down scripts", Test strategy §3 cases 1-5, AC-24 backfill fail-closed, AC-25 downs; plan A7,
# architect A3 ruling "Pending trigger events" 23 Dec): the 11 downs (down/20261224000002_queue_workflow.down.sql, then
# down/20261224000001_order_ready_state.down.sql) restore the pre-11 catalog except the enum value 'ready' (Postgres
# cannot drop it), M2.down refuses (55000) once 11 data exists, and M2's Part 2 backfill / pre-checks work through the
# deploy apply path (`supabase migration up`, whole file in one transaction).
# Sequence:
#   1. guard first: DB_URL must be the local stack (127.0.0.1 / localhost), else FAIL before any psql call;
#      VBASE = the newest migration version below 11-M1 (10's 20261222000002 today; 12's 20261223000001 once 12 merges:
#      merge order 10 -> 12 -> 11-A), `supabase db reset --version VBASE` -> F_base (whole-catalog fingerprint, 10_down
#      query incl. its lossless multi-line escape); `db reset --version 20261224000002` -> F11 (11 objects by name);
#   2. case 5 (guard): on F11 a throwaway center, one check-in, one queue_start_order (an 11 write) -> M2.down refused
#      (55000, guard text), catalog = F11 and every row unchanged;
#   3. case 1 (downs): fresh F11; M2.down -> catalog = F_base except order_state keeps 'ready'; M1.down = no-op; a direct
#      update of an order to 'ready' is refused by the restored orders_shape;
#   4. case 2 (backfill): at the post-down catalog two different staff start one tea each through the 05
#      queue_advance_order (real order.advanced rows); `migration repair --status reverted` + `supabase migration up`
#      (deploy path, one transaction per file) exits 0 with no 55006 / "pending trigger events"; owner_id = the actor of
#      the start row, owner_since = preparing_at; every orders trigger enabled; catalog = F11;
#   5. case 4 (refuse, one person holds two): M2.down again (a backfilled owner is not 11 data for the guard), one staff
#      starts a second tea through 05 -> `migration up` refused (55000, exact text); catalog, rows and migration list
#      unchanged;
#   6. case 3 (refuse, no start row): that staff serves the second tea (05), another order is moved to 'preparing' as
#      owner with orders_before_update disabled (no audit row) -> `migration up` refused (55000, exact text); nothing
#      changes;
#   7. final plain `supabase db reset` with an object check by name (column names, proname, conname, indexname), so
#      later features need not edit it.
# Local ephemeral stack only (CI db job, after 10_down.test.sh; each reset re-creates the 05 M3 cron job, so the next
# CI step switches it off again). Writes data: refuses any non-local DB before any psql call. Test data
# (docs/test-data.md): center e2e-tmp-down11, staff +91 90000 01101 / 01102 (no membership), members
# +91 90000 61101..61104 (D-38 pool); the stack is reset after. TAP output with a fixed plan; any missing line fails.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

PLAN=30
V1=20261224000001
V2=20261224000002
M1_UP="$root/supabase/migrations/${V1}_order_ready_state.sql"
M1_DOWN="$root/supabase/migrations/down/${V1}_order_ready_state.down.sql"
M2_UP="$root/supabase/migrations/${V2}_queue_workflow.sql"
M2_DOWN="$root/supabase/migrations/down/${V2}_queue_workflow.down.sql"
GUARD_TEXT='M2 down refused: 11 data exists (one-way; fix forward)'
REFUSE_NO_START='M2 refused: a preparing order has no start audit row (drain the queue first)'
REFUSE_TWO='M2 refused: a person holds more than one preparing order (drain the queue first)'

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
# Host-anchored (07_down precedent): the authority's host must be 127.0.0.1 or localhost.
if ! [[ "$DB_URL" =~ ^postgres(ql)?://[^@/?#]*@(127\.0\.0\.1|localhost):[0-9]+(/|$) ]]; then
  echo "FAIL: 11_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1
fi

echo "1..$PLAN"
tmp="$(mktemp -d)"
n=0
pass() { n=$((n + 1)); echo "ok $n - 11_down: $1"; }
fail() { n=$((n + 1)); echo "not ok $n - 11_down: $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
apply() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -1 -f "$1" 2>&1; }   # one file, one transaction

cleanup() {
  status=$?
  rm -rf "$tmp"
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

T1="psql and supabase CLI available; 11-M1 and 11-M2 up and down files present"
command -v psql >/dev/null || fail "$T1" "psql is required on the runner"
command -v supabase >/dev/null || fail "$T1" "supabase CLI is required on the runner"
for f in "$M1_UP" "$M1_DOWN" "$M2_UP" "$M2_DOWN"; do
  [ -f "$f" ] || fail "$T1" "missing ${f#"$root"/}"
done
pass "$T1"

# 11 objects by name: 't' when every one exists, 'f' when one is missing (used for F11 and the final reset).
has_11_objects() {
  q "select exists (select 1 from pg_enum where enumtypid = 'public.order_state'::regtype and enumlabel = 'ready')
        and (select count(*) from pg_attribute where attrelid = 'public.orders'::regclass and not attisdropped
                                                and attname in ('ready_at', 'owner_id', 'owner_since')) = 3
        and (select count(*) from pg_constraint where conrelid = 'public.orders'::regclass
                                                 and conname in ('orders_owner_shape', 'orders_ready_time')) = 2
        and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'orders_one_open_per_owner')
        and exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'queue_start_order')
        and exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'queue_take_over_order')
        and exists (select 1 from pg_proc where pronamespace = 'private'::regnamespace and proname = 'queue_staff_names')"
}
# 't' when no 11 object exists (the enum value included).
no_11_objects() {
  q "select not exists (select 1 from pg_enum where enumtypid = 'public.order_state'::regtype and enumlabel = 'ready')
        and not exists (select 1 from pg_attribute where attrelid = 'public.orders'::regclass and not attisdropped
                                                    and attname in ('ready_at', 'owner_id', 'owner_since'))
        and not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'orders_one_open_per_owner')
        and not exists (select 1 from pg_proc where proname in ('queue_start_order', 'queue_take_over_order', 'queue_staff_names')
                                               and pronamespace in ('public'::regnamespace, 'private'::regnamespace))"
}
# 't' when the three 11 columns are absent (after a refused re-up).
no_11_columns() {
  q "select not exists (select 1 from pg_attribute where attrelid = 'public.orders'::regclass and not attisdropped
                                                    and attname in ('ready_at', 'owner_id', 'owner_since'))"
}
# Whole-catalog fingerprint of public + private (identical to 10_down.test.sh, incl. its 10 S4 fix: multi-line values
# escaped losslessly onto one line, \ -> \\, newline -> \n), one line per object property, sorted (C collation).
fingerprint() {
  q "with ns as (select oid, nspname from pg_namespace where nspname in ('public', 'private')),
          ext as (select objid from pg_depend where deptype = 'e'),
          acl(oid, kind, txt) as (
            select c.oid, 'r', coalesce((select string_agg(z.g, ',' order by z.g collate \"C\")
                                         from (select case a.grantee when 0 then 'public' else a.grantee::regrole::text end
                                                      || ':' || a.privilege_type || ':' || a.is_grantable::text as g
                                                 from aclexplode(c.relacl) a) z), 'default')
              from pg_class c join ns on ns.oid = c.relnamespace
            union all
            select p.oid, 'f', coalesce((select string_agg(z.g, ',' order by z.g collate \"C\")
                                         from (select case a.grantee when 0 then 'public' else a.grantee::regrole::text end
                                                      || ':' || a.privilege_type || ':' || a.is_grantable::text as g
                                                 from aclexplode(p.proacl) a) z), 'default')
              from pg_proc p join ns on ns.oid = p.pronamespace)
     select l from (select replace(replace(line, chr(92), chr(92) || chr(92)), chr(10), chr(92) || 'n') as l from (
       select 'rel ' || ns.nspname || '.' || c.relname || ' kind=' || c.relkind::text || ' rls=' || c.relrowsecurity::text
              || ' force=' || c.relforcerowsecurity::text || ' opts=' || coalesce(array_to_string(c.reloptions, ','), '')
              || ' acl=' || acl.txt as line
         from pg_class c join ns on ns.oid = c.relnamespace join acl on acl.oid = c.oid and acl.kind = 'r'
        where c.relkind in ('r', 'p', 'v', 'm', 'S', 'i', 'c') and c.oid not in (select objid from ext)
       union all
       select 'col ' || ns.nspname || '.' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
              || ' notnull=' || a.attnotnull::text || ' ident=' || a.attidentity::text || ' gen=' || a.attgenerated::text
              || ' default=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '')
              || ' acl=' || coalesce(array_to_string(a.attacl, ','), '')
         from pg_attribute a join pg_class c on c.oid = a.attrelid join ns on ns.oid = c.relnamespace
         left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        where c.relkind in ('r', 'p', 'v', 'm', 'c') and a.attnum > 0 and not a.attisdropped
          and c.oid not in (select objid from ext)
       union all
       select 'con ' || ns.nspname || '.' || coalesce(c.relname, t.typname, '-') || ' ' || k.conname || ' type='
              || k.contype::text || ' v=' || k.convalidated::text || ' defer=' || k.condeferrable::text || '/'
              || k.condeferred::text || ' ' || pg_get_constraintdef(k.oid)
         from pg_constraint k join ns on ns.oid = k.connamespace
         left join pg_class c on c.oid = k.conrelid left join pg_type t on t.oid = k.contypid
       union all
       select 'trg ' || pg_get_triggerdef(t.oid) || ' enabled=' || t.tgenabled::text
         from pg_trigger t join pg_class c on c.oid = t.tgrelid join ns on ns.oid = c.relnamespace
        where not t.tgisinternal
       union all
       select 'pol ' || p.schemaname || '.' || p.tablename || ' ' || p.policyname || ' ' || p.permissive || ' '
              || array_to_string(p.roles, ',') || ' ' || p.cmd || ' using=' || coalesce(p.qual, '') || ' check='
              || coalesce(p.with_check, '')
         from pg_policies p where p.schemaname in ('public', 'private')
       union all
       select 'view ' || ns.nspname || '.' || c.relname || ' ' || pg_get_viewdef(c.oid, true)
         from pg_class c join ns on ns.oid = c.relnamespace where c.relkind in ('v', 'm')
       union all
       select 'fn ' || p.oid::regprocedure::text || ' -> ' || pg_get_function_result(p.oid) || ' kind=' || p.prokind::text
              || ' lang=' || l.lanname || ' definer=' || p.prosecdef::text || ' vol=' || p.provolatile::text
              || ' config=' || coalesce(array_to_string(p.proconfig, ','), '') || ' body=' || md5(coalesce(p.prosrc, ''))
              || ' acl=' || acl.txt
         from pg_proc p join ns on ns.oid = p.pronamespace join pg_language l on l.oid = p.prolang
         join acl on acl.oid = p.oid and acl.kind = 'f'
        where p.oid not in (select objid from ext)
       union all
       select 'type ' || ns.nspname || '.' || t.typname || ' ' || t.typtype::text || ' '
              || coalesce((select string_agg(e.enumlabel, ',' order by e.enumsortorder) from pg_enum e
                            where e.enumtypid = t.oid), '')
         from pg_type t join ns on ns.oid = t.typnamespace
        where t.typtype in ('e', 'd') and t.oid not in (select objid from ext)
     ) f) e order by l collate \"C\""
}
fp_diff() { diff "$1" "$2" | grep '^[<>]' | cut -c1-240 | head -n 12 | tr '\n' ' '; }
# Rows of the tables the queue paths write, one line each (md5 of the ordered row JSON); idempotency keys by count.
rows() {
  for t in visits orders credit_ledger credit_ledger_notes audit_events center_memberships; do
    q "select '$t ' || count(*) || ' ' || md5(coalesce(string_agg(to_jsonb(r)::text, ',' order by r::text collate \"C\"), ''))
         from public.$t r"
  done
  q "select 'idempotency_keys ' || count(*) from public.idempotency_keys"
}
mig_list() { q "select coalesce(string_agg(version, ',' order by version), '') from supabase_migrations.schema_migrations"; }
# `supabase migration up` = the deploy apply path (each pending file in one transaction).
mig_up() { supabase migration up --local 2>&1; }

S1=00000000-0000-4000-8000-000000001101
S2=00000000-0000-4000-8000-000000001102
CEN=00000000-0000-4000-8000-0000000c1101
TEA=00000000-0000-4000-8000-00000000a111
TMP=00000000-0000-4000-8000-00000000a112
SHK=00000000-0000-4000-8000-00000000a113
mem() { echo "00000000-0000-4000-8000-00000006110$1"; }
H=1111111111111111111111111111111111111111111111111111111111111111
# Throwaway center e2e-tmp-down11: staff S1, S2; pool members 1-4, each with a membership and opening balance 10;
# tea flavor, temperature and shake (no ice item: the center does not offer ice). Inserted as owner.
seed() {
  local i sql="insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$S1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1101@users.wellnesspass.invalid', '919000001101'),
     ('$S2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1102@users.wellnesspass.invalid', '919000001102');
   insert into public.profiles (id, display_name, phone_e164) values
     ('$S1', 'E2E Down11 Staff One', '+919000001101'),
     ('$S2', 'E2E Down11 Staff Two', '+919000001102');
   insert into public.centers (id, slug, name) values ('$CEN', 'e2e-tmp-down11', 'E2E Down11 Center');
   insert into public.role_assignments (user_id, role, center_id) values ('$S1', 'staff', '$CEN'), ('$S2', 'staff', '$CEN');
   insert into public.menu_items (id, center_id, kind, code, label) values
     ('$TEA', '$CEN', 'tea_flavor', 'lemon', 'Lemon'),
     ('$TMP', '$CEN', 'tea_temperature', 'hot', 'Hot'),
     ('$SHK', '$CEN', 'shake', 'vanilla', 'Vanilla');"
  for i in 1 2 3 4; do
    sql="$sql
   insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$(mem "$i")', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-6110$i@users.wellnesspass.invalid', '91900006110$i');
   insert into public.profiles (id, display_name, phone_e164) values ('$(mem "$i")', 'E2E Down11 Member $i', '+91900006110$i');
   insert into public.center_memberships
     (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
      consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
   values ('00000000-0000-4000-8000-00000000d11$i', '$(mem "$i")', '$CEN', '+91900006110$i', 'E2E Down11 Member $i', 'active', now(),
           now(), '$S1', 'center_admin', 'r1-draft', '$S1');
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity)
   values ('00000000-0000-4000-8000-00000000f11$i', '00000000-0000-4000-8000-00000000d11$i', '$(mem "$i")', '$CEN', 'opening_balance', 10);
   insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role)
   values ('00000000-0000-4000-8000-00000000f11$i', '$(mem "$i")', '$CEN', 'E2E down11 paper register', '$S1', 'center_admin');"
  done
  q "$sql" >/dev/null
}
# member_check_in (10 signature, no ice) for member $1 -> prints the tea order id; empty when refused.
checkin() {
  q "select r->'tea'->>'orderId' from (select public.member_check_in('$(mem "$1")', gen_random_uuid(), '$H', 'e2e-tmp-down11',
                                                                    '$TEA', false, '$TMP', '$SHK', null, null) r) x
      where (r->>'ok')::boolean"
}
# 05 queue_advance_order by staff $1 on order $2 from state $3 -> prints ok (true/false).
advance05() { q "select public.queue_advance_order('$1', gen_random_uuid(), '$H', '$2', '$3')->>'ok'"; }
# Moves order $1 queued -> preparing as owner with orders_before_update disabled (test only; no audit row). The
# queued deferred checks fire before the enable (55006 rule).
move_unaudited() {
  printf '%s\n' "alter table public.orders disable trigger orders_before_update;" \
    "update public.orders set state = 'preparing', preparing_at = now(), state_changed_at = now() where id = '$1' and state = 'queued';" \
    "set constraints all immediate;" \
    "alter table public.orders enable trigger orders_before_update;" > "$tmp/move.sql"
  apply "$tmp/move.sql"
}

# --- 1. the pre-11 state (F_base) and the 11 state (F11) ---------------------------------------------------------------
VBASE="$(ls "$root"/supabase/migrations/*.sql | sed -n 's|.*/\([0-9]\{14\}\)_[^/]*\.sql$|\1|p' | sort | awk -v v="$V1" '$1 < v' | tail -n 1)"
T2="reset to the newest version below $V1 (VBASE ${VBASE:-none}: 10 or 12); no 11 object (no 'ready' label, no orders.ready_at/owner_id/owner_since, no 11 function)"
[ -n "$VBASE" ] || fail "$T2" "no migration version below $V1"
out="$(supabase db reset --local --version "$VBASE" 2>&1)" || fail "$T2" "supabase db reset --version $VBASE failed: $out"
[ "$(no_11_objects)" = t ] || fail "$T2" "an 11 object exists after reset to $VBASE"
pass "$T2"

fingerprint > "$tmp/f_base"
fp_lines="$(wc -l < "$tmp/f_base")"
base_enum="$(grep -E '^type public\.order_state e ' "$tmp/f_base" || true)"
T3="F_base catalog fingerprint non-empty; order_state without ready"
[ "$fp_lines" -gt 200 ] && grep -Eq '^type public\.order_state e .*,preparing,served,' <<<"$base_enum" \
  || fail "$T3" "$fp_lines lines at $VBASE; '$base_enum'"
pass "$T3"

T4="supabase db reset --version $V2: every 11 object exists by name (F11)"
out="$(supabase db reset --local --version "$V2" 2>&1)" || fail "$T4" "supabase db reset --version $V2 failed: $out"
[ "$(has_11_objects)" = t ] || fail "$T4" "an 11 object is missing at $V2"
fingerprint > "$tmp/f11"
pass "$T4"

# --- 2. case 5: an 11 write makes M2.down one-way -----------------------------------------------------------------------
T5="throwaway center e2e-tmp-down11: two staff, four pool members with memberships (opening balance 10), menu, inserted as owner"
seed 2>"$tmp/err" || fail "$T5" "$(cat "$tmp/err")"
pass "$T5"

T6="one check-in, then queue_start_order by staff one (an 11 write): tea preparing, owner = staff one, start audit row names owner_id"
tea="$(checkin 1)"
[ -n "$tea" ] || fail "$T6" "check-in refused"
got="$(q "select public.queue_start_order('$S1', gen_random_uuid(), '$H', '$tea')->>'ok'")"
[ "$got" = true ] || fail "$T6" "queue_start_order: ok=$got"
got="$(q "select o.state || ':' || (o.owner_id = '$S1')::text || ':' || exists (select 1 from public.audit_events a
             where a.object_id = o.id and a.action = 'order.advanced' and a.after ? 'owner_id')::text
            from public.orders o where o.id = '$tea'")"
[ "$got" = 'preparing:true:true' ] || fail "$T6" "got '$got'"
pass "$T6"

rows > "$tmp/rows_11"
rc=0
out="$(apply "$M2_DOWN")" || rc=$?
T7="M2.down refused after an 11 write: non-zero exit, SQLSTATE 55000 and the guard text"
case "$rc|$out" in
  0'|'*) fail "$T7" "M2.down succeeded (exit 0): $(head -c 400 <<<"$out")" ;;
  *"ERROR:  55000: $GUARD_TEXT"*) pass "$T7" ;;
  *) fail "$T7" "exit $rc, got '$(head -c 400 <<<"$out")'" ;;
esac

T8="after the refusal catalog = F11 and every row unchanged"
fingerprint > "$tmp/f_refused"
cmp -s "$tmp/f11" "$tmp/f_refused" || fail "$T8" "$(fp_diff "$tmp/f11" "$tmp/f_refused")"
rows > "$tmp/rows_refused"
cmp -s "$tmp/rows_11" "$tmp/rows_refused" \
  || fail "$T8" "rows differ: $(diff "$tmp/rows_11" "$tmp/rows_refused" | cut -c1-200 | head -n 6 | tr '\n' ' ')"
pass "$T8"

# --- 3. case 1: fresh F11, M2.down, M1.down ----------------------------------------------------------------------------
T9="supabase db reset --version $V2 (fresh, no 11 data): catalog = F11"
out="$(supabase db reset --local --version "$V2" 2>&1)" || fail "$T9" "$out"
fingerprint > "$tmp/f_fresh"
cmp -s "$tmp/f11" "$tmp/f_fresh" || fail "$T9" "$(fp_diff "$tmp/f11" "$tmp/f_fresh")"
pass "$T9"

out="$(apply "$M2_DOWN")" || fail "apply down/$(basename "$M2_DOWN") (psql -1 -f): the guard passes with no 11 data" "$out"
pass "apply down/$(basename "$M2_DOWN") (psql -1 -f): the guard passes with no 11 data"
fingerprint > "$tmp/f_m2down"

T11="after M2.down catalog = F_base except the retained enum value (order_state keeps ready); no 11 column, index or function"
diff "$tmp/f_base" "$tmp/f_m2down" | grep '^[<>]' > "$tmp/d_down" || true
printf '%s\n' "< $base_enum" "> $(sed 's/,preparing,/,preparing,ready,/' <<<"$base_enum")" > "$tmp/d_want"
cmp -s "$tmp/d_want" "$tmp/d_down" || fail "$T11" "$(cut -c1-200 "$tmp/d_down" | head -n 12 | tr '\n' ' ')"
pass "$T11"

T12="apply down/$(basename "$M1_DOWN") (psql -1 -f): no-op, catalog unchanged by it"
out="$(apply "$M1_DOWN")" || fail "$T12" "$out"
fingerprint > "$tmp/f_down"
cmp -s "$tmp/f_m2down" "$tmp/f_down" || fail "$T12" "$(fp_diff "$tmp/f_m2down" "$tmp/f_down")"
pass "$T12"

T13="at the post-down catalog: seed, then check-ins of members 1 and 2 through member_check_in (tea queued)"
seed 2>"$tmp/err" || fail "$T13" "$(cat "$tmp/err")"
tea1="$(checkin 1)"; tea2="$(checkin 2)"
[ -n "$tea1" ] && [ -n "$tea2" ] || fail "$T13" "a check-in was refused (tea1='$tea1' tea2='$tea2')"
pass "$T13"

T14="a direct update of a tea order to 'ready' (orders_before_update disabled inside the rolled-back transaction) is refused by the restored orders_shape (23514)"
printf '%s\n' "alter table public.orders disable trigger orders_before_update;" \
  "update public.orders set state = 'ready', state_changed_at = now() where id = '$tea1';" > "$tmp/ready.sql"
rc=0
out="$(apply "$tmp/ready.sql")" || rc=$?
case "$rc|$out" in
  0'|'*) fail "$T14" "the update to ready succeeded" ;;
  *"ERROR:  23514:"*'"orders_shape"'*) pass "$T14" ;;
  *) fail "$T14" "exit $rc, got '$(head -c 400 <<<"$out")'" ;;
esac

# --- 4. case 2: backfill through the deploy apply path ------------------------------------------------------------------
T15="05 queue_advance_order: staff one starts member 1's tea, staff two starts member 2's tea (real order.advanced rows)"
[ "$(advance05 "$S1" "$tea1" queued)" = true ] && [ "$(advance05 "$S2" "$tea2" queued)" = true ] \
  || fail "$T15" "an advance was refused"
got="$(q "select string_agg(o.state || ':' || (select a.actor_id::text from public.audit_events a
                                                 where a.object_type = 'order' and a.object_id = o.id
                                                   and a.action = 'order.advanced' and a.after->>'state' = 'preparing'),
                            ',' order by o.id)
            from public.orders o where o.id in ('$tea1', '$tea2')")"
want="$(q "select string_agg(x.s, ',' order by x.id) from (values ('$tea1'::uuid, 'preparing:$S1'), ('$tea2'::uuid, 'preparing:$S2')) x(id, s)")"
[ "$got" = "$want" ] || fail "$T15" "got '$got', want '$want'"
pass "$T15"

out="$(supabase migration repair --local --status reverted "$V2" "$V1" 2>&1)" || fail "migration repair marks $V2 $V1 reverted" "$out"
pass "migration repair marks $V2 $V1 reverted"

T17="supabase migration up (deploy path, whole file in one transaction) re-applies 11-M1 and 11-M2 over 2 preparing orders: exit 0, no 55006 / pending trigger events"
rc=0
out="$(mig_up)" || rc=$?
[ "$rc" = 0 ] || fail "$T17" "exit $rc: $(head -c 600 <<<"$out")"
if grep -Eqi '55006|pending trigger events' <<<"$out"; then fail "$T17" "output holds 55006: $(head -c 600 <<<"$out")"; fi
pass "$T17"

T18="backfill: each preparing order's owner_id = the actor of its latest start row, owner_since = preparing_at; no other order has an owner"
got="$(q "select string_agg(o.id::text || ':' || coalesce(o.owner_id::text, '-') || ':' || (o.owner_since is not distinct from o.preparing_at)::text,
                            ',' order by o.id) from public.orders o where o.owner_id is not null or o.owner_since is not null
                                                                       or o.state = 'preparing'")"
want="$(q "select string_agg(x.s, ',' order by x.id) from (values ('$tea1'::uuid, '$tea1:$S1:true'), ('$tea2'::uuid, '$tea2:$S2:true')) x(id, s)")"
[ "$got" = "$want" ] || fail "$T18" "got '$got', want '$want'"
pass "$T18"

# 11 A11 (verifier A7 note): exact count. orders carries exactly 5 non-internal triggers (04: orders_append_only,
# orders_no_truncate, orders_before_insert, orders_before_update; 05: constraint trigger orders_state_consistent);
# 11 adds none.
T19="every trigger on orders is enabled after the re-up (exactly 5, all pg_trigger.tgenabled = 'O')"
got="$(q "select count(*) || ':' || count(*) filter (where tgenabled <> 'O') from pg_trigger
           where tgrelid = 'public.orders'::regclass and not tgisinternal")"
[ "$got" = "5:0" ] || fail "$T19" "triggers total:not-enabled = $got, want 5:0"
pass "$T19"

T20="after the backfill re-up catalog = F11; migration list holds $V1 and $V2"
fingerprint > "$tmp/f_reup"
cmp -s "$tmp/f11" "$tmp/f_reup" || fail "$T20" "$(fp_diff "$tmp/f11" "$tmp/f_reup")"
[ "$(q "select count(*) from supabase_migrations.schema_migrations where version in ('$V1', '$V2')")" = 2 ] \
  || fail "$T20" "migration list: $(mig_list)"
pass "$T20"

# --- 5. case 4: one person holds two preparing orders -> refused --------------------------------------------------------
T21="M2.down again (backfilled owners are not 11 data for the guard) + migration repair marks $V2 reverted (11-M1 stays applied)"
out="$(apply "$M2_DOWN")" || fail "$T21" "$out"
out="$(supabase migration repair --local --status reverted "$V2" 2>&1)" || fail "$T21" "$out"
[ "$(no_11_columns)" = t ] || fail "$T21" "an 11 column is still there"
pass "$T21"

T22="member 3 checks in; staff one starts its tea through 05 queue_advance_order (05 allowed one person two preparing orders)"
tea3="$(checkin 3)"
[ -n "$tea3" ] || fail "$T22" "check-in refused"
[ "$(advance05 "$S1" "$tea3" queued)" = true ] || fail "$T22" "advance refused"
[ "$(q "select count(*) from public.orders where id in ('$tea1', '$tea3') and state = 'preparing'")" = 2 ] \
  || fail "$T22" "staff one does not hold two preparing orders"
pass "$T22"

fingerprint > "$tmp/f_pre4"; rows > "$tmp/rows_pre4"; mig_list > "$tmp/mig_pre4"
T23="supabase migration up refused: SQLSTATE 55000 and '$REFUSE_TWO'"
rc=0
out="$(mig_up)" || rc=$?
[ "$rc" != 0 ] || fail "$T23" "migration up succeeded"
grep -Fq "$REFUSE_TWO" <<<"$out" && grep -Fq 55000 <<<"$out" || fail "$T23" "exit $rc, got '$(head -c 600 <<<"$out")'"
pass "$T23"

T24="nothing changed: no 11 column, catalog, rows and migration list as before"
[ "$(no_11_columns)" = t ] || fail "$T24" "an 11 column exists"
fingerprint > "$tmp/f_post4"; cmp -s "$tmp/f_pre4" "$tmp/f_post4" || fail "$T24" "$(fp_diff "$tmp/f_pre4" "$tmp/f_post4")"
rows > "$tmp/rows_post4"; cmp -s "$tmp/rows_pre4" "$tmp/rows_post4" \
  || fail "$T24" "rows differ: $(diff "$tmp/rows_pre4" "$tmp/rows_post4" | cut -c1-200 | head -n 6 | tr '\n' ' ')"
[ "$(mig_list)" = "$(cat "$tmp/mig_pre4")" ] || fail "$T24" "migration list changed: $(mig_list)"
pass "$T24"

# --- 6. case 3: a preparing order without a start row -> refused --------------------------------------------------------
T25="staff one serves member 3's tea (05); member 4 checks in and its tea is moved to preparing as owner with orders_before_update disabled (no start row)"
[ "$(advance05 "$S1" "$tea3" preparing)" = true ] || fail "$T25" "advance preparing -> served refused"
tea4="$(checkin 4)"
[ -n "$tea4" ] || fail "$T25" "check-in refused"
out="$(move_unaudited "$tea4")" || fail "$T25" "$out"
got="$(q "select o.state || ':' || exists (select 1 from public.audit_events a where a.object_id = o.id
                                              and a.action = 'order.advanced')::text
            from public.orders o where o.id = '$tea4'")"
[ "$got" = 'preparing:false' ] || fail "$T25" "got '$got'"
[ "$(q "select count(*) from pg_trigger where tgrelid = 'public.orders'::regclass and not tgisinternal and tgenabled <> 'O'")" = 0 ] \
  || fail "$T25" "a trigger on orders is left disabled"
pass "$T25"

fingerprint > "$tmp/f_pre3"; rows > "$tmp/rows_pre3"; mig_list > "$tmp/mig_pre3"
T26="supabase migration up refused: SQLSTATE 55000 and '$REFUSE_NO_START'"
rc=0
out="$(mig_up)" || rc=$?
[ "$rc" != 0 ] || fail "$T26" "migration up succeeded"
grep -Fq "$REFUSE_NO_START" <<<"$out" && grep -Fq 55000 <<<"$out" || fail "$T26" "exit $rc, got '$(head -c 600 <<<"$out")'"
pass "$T26"

T27="nothing changed: no 11 column, catalog, rows and migration list as before"
[ "$(no_11_columns)" = t ] || fail "$T27" "an 11 column exists"
fingerprint > "$tmp/f_post3"; cmp -s "$tmp/f_pre3" "$tmp/f_post3" || fail "$T27" "$(fp_diff "$tmp/f_pre3" "$tmp/f_post3")"
rows > "$tmp/rows_post3"; cmp -s "$tmp/rows_pre3" "$tmp/rows_post3" \
  || fail "$T27" "rows differ: $(diff "$tmp/rows_pre3" "$tmp/rows_post3" | cut -c1-200 | head -n 6 | tr '\n' ' ')"
[ "$(mig_list)" = "$(cat "$tmp/mig_pre3")" ] || fail "$T27" "migration list changed: $(mig_list)"
pass "$T27"

# --- 7. final full reset ------------------------------------------------------------------------------------------------
T28="final full reset (all migrations) succeeds"
supabase db reset --local >/dev/null 2>&1 || fail "$T28" "supabase db reset failed"
pass "$T28"
T29="after the full reset the 11 objects exist by name (ready label; orders.ready_at/owner_id/owner_since; orders_owner_shape, orders_ready_time; orders_one_open_per_owner; queue_start_order, queue_take_over_order, private.queue_staff_names)"
[ "$(has_11_objects)" = t ] || fail "$T29" "an 11 object is missing after the full reset"
pass "$T29"
T30="after the full reset every trigger on orders is enabled"
[ "$(q "select count(*) from pg_trigger where tgrelid = 'public.orders'::regclass and not tgisinternal and tgenabled <> 'O'")" = 0 ] \
  || fail "$T30" "a trigger on orders is disabled"
pass "$T30"

[ "$n" = "$PLAN" ] || { echo "not ok $((n + 1)) - 11_down: TAP plan: ran $n tests, planned $PLAN"; echo "FAIL: plan mismatch"; exit 1; }
