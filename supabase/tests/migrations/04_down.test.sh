#!/usr/bin/env bash
# 04 A8 (I-5 as amended 6 Dec): the 04 downs restore the 03 database; debit rows stay.
# - reset to the last 03 migration (20261205000001) and snapshot the 03 objects that 04 replaces or widens:
#   private.credit_ledger_reserved_types (md5(prosrc), definer/config/language, EXECUTE grants),
#   pg_get_constraintdef of credit_ledger_shape, public.ledger_history (column list + reloptions incl.
#   security_invoker, view definition, grants), and the credit_ledger columns / constraints / indexes;
# - non-vacuity guards: each of the three main snapshots (reserved-types body, credit_ledger_shape, ledger_history
#   columns + reloptions) is non-empty, and after the 04 up (05 #7: the two 04 files via psql + migration repair
#   --status applied, never 05+) each one DIFFERS from its 03
#   snapshot, so the equality checks after the downs are proven able to fail;
# - insert as owner one membership with an opening balance and one complete visit (tea + shake + −1 debit, one
#   transaction, deferred visits_complete satisfied), so the downs drop tables that hold rows and must keep the debit;
# - run the 04 downs newest first (psql -X -v ON_ERROR_STOP=1 -1 -f);
# - assert every 04 object is gone, the debit row and every ledger row are unchanged (balance unchanged), and the
#   03 objects equal their snapshots (plus: a debit is again rejected as reserved, as in 03);
# - migration repair --status reverted + `supabase db reset` (re-up: stack back to all migrations, no data).
# Local ephemeral stack only (CI db job, after 03_down.test.sh). Writes data: refuses any non-local DB before any
# psql call. Test data: admin persona +91 90000 04091, member +91 90000 64091 (D-38 pool); the stack is reset after.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

LAST03=20261205000001
VERSIONS_04=(20261206000002 20261206000001)   # newest first
DOWN_DIR="$root/supabase/migrations/down"

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "FAIL: 04_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1 ;;
esac

n=0
pass() { n=$((n + 1)); echo "ok $n - $1"; }
fail() { n=$((n + 1)); echo "not ok $n - $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

command -v psql >/dev/null || fail "psql available" "psql is required on the runner"
command -v supabase >/dev/null || fail "supabase CLI available" "supabase CLI is required on the runner"

RT="private.credit_ledger_reserved_types()"

# 03 snapshots (psql text) -------------------------------------------------------------------------------------
snap_rt_md5() { q "select coalesce((select md5(prosrc) from pg_proc where oid = to_regprocedure('$RT')), '')"; }
snap_rt_shape() {
  q "select coalesce((select concat_ws(' | ', p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''),
                                       p.provolatile::text, pg_get_function_result(p.oid), l.lanname)
                        from pg_proc p join pg_language l on l.oid = p.prolang
                       where p.oid = to_regprocedure('$RT')), '')"
}
snap_rt_grants() {
  q "select string_agg(r || ':' || has_function_privilege(r, '$RT', 'EXECUTE')::text, ',' order by r collate \"C\")
       from unnest(array['public', 'anon', 'authenticated', 'service_role']) r"
}
snap_shape() {
  q "select coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c
                       where c.conrelid = 'public.credit_ledger'::regclass and c.conname = 'credit_ledger_shape'), '')"
}
# column list (name:type, in attnum order) + reloptions (security_invoker)
snap_lh() {
  q "select coalesce((select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod), ',' order by a.attnum)
                        from pg_attribute a
                       where a.attrelid = to_regclass('public.ledger_history') and a.attnum > 0 and not a.attisdropped), '')
            || ' | ' ||
            coalesce((select array_to_string(c.reloptions, ',') from pg_class c
                       where c.oid = to_regclass('public.ledger_history')), '')"
}
snap_lh_def() { q "select coalesce(pg_get_viewdef(to_regclass('public.ledger_history'), true), '')"; }
snap_lh_acl() {
  q "select coalesce(string_agg(x.g, ',' order by x.g collate \"C\"), '')
       from (select case a.grantee when 0 then 'public' else a.grantee::regrole::text end || ':'
                    || a.privilege_type || ':' || a.is_grantable::text as g
               from pg_class c, aclexplode(c.relacl) a where c.oid = to_regclass('public.ledger_history')) x"
}
snap_cl_cols() {
  q "select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text, ','
                       order by a.attnum)
       from pg_attribute a where a.attrelid = 'public.credit_ledger'::regclass and a.attnum > 0 and not a.attisdropped"
}
snap_cl_cons() {
  q "select string_agg(c.conname || ':' || c.contype::text || ':' || c.convalidated::text, ',' order by c.conname collate \"C\")
       from pg_constraint c where c.conrelid = 'public.credit_ledger'::regclass"
}
snap_cl_idx() {
  q "select string_agg(indexname || ':' || indexdef, ' ; ' order by indexname collate \"C\")
       from pg_indexes where schemaname = 'public' and tablename = 'credit_ledger'"
}
snap_cl_trg() {
  q "select string_agg(t.tgname || ':' || t.tgfoid::regproc::text || ':' || t.tgenabled::text, ',' order by t.tgname collate \"C\")
       from pg_trigger t where t.tgrelid = 'public.credit_ledger'::regclass and not t.tgisinternal"
}

# --- 1. snapshot at the last 03 migration ------------------------------------------------------------------------
out="$(supabase db reset --local --version "$LAST03" 2>&1)" || fail "reset to $LAST03" "supabase db reset --version $LAST03 failed: $out"
[ "$(q "select to_regclass('public.visits') is null and to_regclass('public.credit_ledger') is not null")" = t ] \
  || fail "at $LAST03 03 exists and no 04 table exists" "public.visits exists or public.credit_ledger is missing after reset to $LAST03"
pass "at $LAST03 03 exists and no 04 table exists"

S_RT="$(snap_rt_md5)"
S_RT_SHAPE="$(snap_rt_shape)"
S_RT_GRANTS="$(snap_rt_grants)"
S_SHAPE="$(snap_shape)"
S_LH="$(snap_lh)"
S_LH_DEF="$(snap_lh_def)"
S_LH_ACL="$(snap_lh_acl)"
S_CL_COLS="$(snap_cl_cols)"
S_CL_CONS="$(snap_cl_cons)"
S_CL_IDX="$(snap_cl_idx)"
S_CL_TRG="$(snap_cl_trg)"

# Non-vacuity (a): every 03 snapshot is non-empty (an empty snapshot would make "equal after the downs" trivially
# true if the down also left the object missing).
[ -n "$S_RT" ] && [ -n "$S_RT_SHAPE" ] \
  || fail "03 snapshot non-empty: credit_ledger_reserved_types body" "md5='$S_RT' shape='$S_RT_SHAPE' at $LAST03"
pass "03 snapshot non-empty: credit_ledger_reserved_types body"
[ -n "$S_SHAPE" ] || fail "03 snapshot non-empty: credit_ledger_shape" "no credit_ledger_shape at $LAST03"
pass "03 snapshot non-empty: credit_ledger_shape"
case "$S_LH" in
  *:*' | '*security_invoker=true*) pass "03 snapshot non-empty: ledger_history columns + reloptions (security_invoker=true)" ;;
  *) fail "03 snapshot non-empty: ledger_history columns + reloptions (security_invoker=true)" "ledger_history snapshot at $LAST03 = '$S_LH'" ;;
esac
[ -n "$S_LH_DEF" ] && [ -n "$S_LH_ACL" ] && [ -n "$S_RT_GRANTS" ] && [ -n "$S_CL_COLS" ] && [ -n "$S_CL_CONS" ] \
  && [ -n "$S_CL_IDX" ] && [ -n "$S_CL_TRG" ] \
  || fail "03 snapshots non-empty: ledger_history def/grants, reserved-types grants, credit_ledger columns/constraints/indexes/triggers" \
          "an empty snapshot at $LAST03"
pass "03 snapshots non-empty: ledger_history def/grants, reserved-types grants, credit_ledger columns/constraints/indexes/triggers"

# --- 2. apply 04 -------------------------------------------------------------------------------------------------
# 05 contract change #7 (05 step A4, owner-approved): apply ONLY the two 04 files (psql, oldest first, one
# transaction each) and record them with `migration repair --status applied`, instead of `supabase migration up`
# (which would apply 05+ too). So this test proves the 04 downs against exactly 04, and never depends on 05 downs.
for v in 20261206000001 20261206000002; do
  f="$(ls "$root"/supabase/migrations/"$v"_*.sql 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] || fail "migration up applies 04" "no supabase/migrations/${v}_*.sql"
  out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$f" 2>&1)" \
    || fail "migration up applies 04" "psql -f $(basename "$f") failed: $out"
done
out="$(supabase migration repair --local --status applied 20261206000001 20261206000002 2>&1)" \
  || fail "migration up applies 04" "supabase migration repair --status applied failed: $out"
[ "$(q "select to_regclass('public.visits') is not null and to_regclass('public.orders') is not null
               and to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer)') is not null")" = t ] \
  || fail "migration up applies 04" "04 objects missing after migration up"
pass "migration up applies 04"

# Non-vacuity (b): at the 04-up state, before the downs, each of the three differs from its 03 snapshot, so the
# restore checks in step 6 compare against something the 04 up really changed.
[ "$(snap_rt_md5)" != "$S_RT" ] \
  || fail "04 up changes credit_ledger_reserved_types (body differs from 03)" "md5(prosrc) after the 04 up equals the 03 snapshot '$S_RT'"
pass "04 up changes credit_ledger_reserved_types (body differs from 03)"
[ "$(snap_shape)" != "$S_SHAPE" ] \
  || fail "04 up changes credit_ledger_shape (differs from 03)" "credit_ledger_shape after the 04 up equals the 03 definition"
pass "04 up changes credit_ledger_shape (differs from 03)"
[ "$(snap_lh)" != "$S_LH" ] \
  || fail "04 up changes ledger_history columns + reloptions (differs from 03)" "ledger_history after the 04 up equals the 03 snapshot '$S_LH'"
pass "04 up changes ledger_history columns + reloptions (differs from 03)"

# --- 3. rows: membership, opening balance, one complete visit with its debit -------------------------------------
CA=00000000-0000-4000-8000-000000004091
MEM=00000000-0000-4000-8000-000000064091
CEN=00000000-0000-4000-8000-0000000c4091
MSHIP=00000000-0000-4000-8000-00000000d491
OB=00000000-0000-4000-8000-00000000f491
TEA=00000000-0000-4000-8000-00000000a491
TMP=00000000-0000-4000-8000-00000000a492
SHK=00000000-0000-4000-8000-00000000a493
VIS=00000000-0000-4000-8000-00000000b491
DEB=00000000-0000-4000-8000-00000000f492
REQ=00000000-0000-4000-8000-00000000c491
q "insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$CA',  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-4091@users.wellnesspass.invalid',  '919000004091'),
     ('$MEM', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-64091@users.wellnesspass.invalid', '919000064091');
   insert into public.profiles (id, display_name, phone_e164) values
     ('$CA',  'E2E Down4 Admin',  '+919000004091'),
     ('$MEM', 'E2E Down4 Member', '+919000064091');
   insert into public.centers (id, slug, name) values ('$CEN', 'e2e-down4', 'E2E Down4 Center');
   insert into public.role_assignments (user_id, role, center_id) values ('$CA', 'center_admin', '$CEN');
   insert into public.center_memberships
     (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
      consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
   values ('$MSHIP', '$MEM', '$CEN', '+919000064091', 'E2E Down4 Member', 'active', now(),
           now(), '$CA', 'center_admin', 'r1-draft', '$CA');
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity)
   values ('$OB', '$MSHIP', '$MEM', '$CEN', 'opening_balance', 10);
   insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role)
   values ('$OB', '$MEM', '$CEN', 'E2E down4 paper register', '$CA', 'center_admin');
   insert into public.menu_items (id, center_id, kind, code, label) values
     ('$TEA', '$CEN', 'tea_flavor', 'lemon', 'Lemon'),
     ('$TMP', '$CEN', 'tea_temperature', 'hot', 'Hot'),
     ('$SHK', '$CEN', 'shake', 'vanilla', 'Vanilla');" \
  || fail "03 + menu rows inserted as owner" "could not insert the membership, opening balance or menu rows"
pass "03 + menu rows inserted as owner"

# One transaction (psql -c with several statements): visit, tea, shake, debit; visits_complete fires at commit.
q "insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, status, request_id)
   values ('$VIS', '$MSHIP', '$MEM', '$CEN', current_date, 1, 'active', '$REQ');
   insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label,
                              temperature_id, temperature_code, temperature_label, surprise)
   values ('$VIS', '$MEM', '$CEN', 'tea', 'queued', '$TEA', 'lemon', 'Lemon', '$TMP', 'hot', 'Hot', false);
   insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise)
   values ('$VIS', '$MEM', '$CEN', 'shake', 'locked', '$SHK', 'vanilla', 'Vanilla', false);
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity, visit_id)
   values ('$DEB', '$MSHIP', '$MEM', '$CEN', 'debit', -1, '$VIS');" \
  || fail "one complete visit (tea + shake + debit) inserted as owner" "could not insert the visit, its orders or its debit"
got="$(q "select (select count(*) from public.visits) || '/' || (select count(*) from public.orders)
              || '/' || (select count(*) from public.credit_ledger where entry_type = 'debit')
              || '/' || (select sum(quantity) from public.credit_ledger where membership_id = '$MSHIP')")"
[ "$got" = "1/2/1/9" ] || fail "one complete visit (tea + shake + debit) inserted as owner" "visits/orders/debits/balance = $got, want 1/2/1/9"
pass "one complete visit (tea + shake + debit) inserted as owner"

ledger_rows() {
  q "select coalesce(string_agg(concat_ws(':', id, membership_id, user_id, center_id, entry_type, quantity,
                                          coalesce(subscription_id::text, ''), coalesce(order_ref, ''),
                                          coalesce(voids_entry_id::text, ''), created_at),
                                ',' order by id), '')
       from public.credit_ledger"
}
L_BEFORE="$(ledger_rows)"
[ -n "$L_BEFORE" ] || fail "ledger rows recorded before the downs" "empty ledger before the downs"
pass "ledger rows recorded before the downs"

# --- 4. the 04 downs, newest first ---------------------------------------------------------------------------------
for v in "${VERSIONS_04[@]}"; do
  f="$(ls "$DOWN_DIR"/"$v"_*.down.sql 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] || fail "apply down for $v" "no $DOWN_DIR/${v}_*.down.sql"
  out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$f" 2>&1)" || fail "apply down/$(basename "$f")" "$out"
  pass "apply down/$(basename "$f")"
done

# --- 5. every 04 object is gone --------------------------------------------------------------------------------------
left_rel="$(q "select coalesce(string_agg(c.relname, ',' order by c.relname collate \"C\"), '')
                 from pg_class c join pg_namespace s on s.oid = c.relnamespace
                where s.nspname = 'public' and c.relname in
                  ('menu_items', 'visits', 'orders', 'my_visits', 'credit_ledger_one_debit_per_visit',
                   'visits_one_active', 'visits_user_time', 'visits_center_time', 'orders_center_queue',
                   'orders_user', 'menu_items_center_kind')")"
[ -z "$left_rel" ] || fail "every 04 object gone: 3 tables, view my_visits, 04 indexes" "still there: $left_rel"
pass "every 04 object gone: 3 tables, view my_visits, 04 indexes"

left_typ="$(q "select coalesce(string_agg(t.typname, ',' order by t.typname collate \"C\"), '')
                 from pg_type t join pg_namespace s on s.oid = t.typnamespace
                where s.nspname = 'public' and t.typname in ('menu_item_kind', 'order_kind', 'order_state', 'visit_status')")"
[ -z "$left_typ" ] || fail "every 04 object gone: 4 types" "still there: $left_typ"
pass "every 04 object gone: 4 types"

left_fn="$(q "select coalesce(string_agg(s.nspname || '.' || p.proname, ',' order by s.nspname collate \"C\", p.proname collate \"C\"), '')
                from pg_proc p join pg_namespace s on s.oid = p.pronamespace
               where (s.nspname = 'private' and p.proname in
                       ('service_day', 'menu_items_before_update', 'visits_before_update', 'orders_before_insert',
                        'orders_before_update', 'visits_check_complete'))
                  or (s.nspname = 'public' and p.proname in ('member_check_in', 'ops_upsert_menu_item'))")"
[ -z "$left_fn" ] || fail "every 04 object gone: member_check_in, ops_upsert_menu_item, service_day, 5 trigger functions" "still there: $left_fn"
pass "every 04 object gone: member_check_in, ops_upsert_menu_item, service_day, 5 trigger functions"

left_col="$(q "select count(*) from pg_attribute where attrelid = 'public.credit_ledger'::regclass
                  and attname = 'visit_id' and not attisdropped")"
left_con="$(q "select count(*) from pg_constraint where conrelid = 'public.credit_ledger'::regclass and conname = 'credit_ledger_visit_fk'")"
[ "$left_col/$left_con" = "0/0" ] || fail "every 04 object gone: credit_ledger.visit_id, credit_ledger_visit_fk" "visit_id columns/fk = $left_col/$left_con"
pass "every 04 object gone: credit_ledger.visit_id, credit_ledger_visit_fk"

left_pol="$(q "select coalesce(string_agg(tablename || '.' || policyname, ',' order by policyname collate \"C\"), '')
                 from pg_policies where schemaname = 'public'
                  and policyname in ('menu_items_select', 'visits_select', 'orders_select')")"
[ -z "$left_pol" ] || fail "every 04 object gone: policies menu_items_select, visits_select, orders_select" "still there: $left_pol"
pass "every 04 object gone: policies menu_items_select, visits_select, orders_select"

[ "$(q "select to_regprocedure('private.history_immutable()') is not null")" = t ] \
  || fail "03 private.history_immutable() kept" "private.history_immutable() was dropped by the 04 downs"
pass "03 private.history_immutable() kept"

# --- 6. debit rows stay; the 03 objects equal their snapshots ------------------------------------------------------
got="$(q "select count(*) || ':' || coalesce(min(quantity), 0) from public.credit_ledger where id = '$DEB' and entry_type = 'debit'")"
[ "$got" = "1:-1" ] || fail "debit row kept after the downs (append-only)" "debit row $DEB count:quantity = $got, want 1:-1"
pass "debit row kept after the downs (append-only)"

got="$(ledger_rows)"
[ "$got" = "$L_BEFORE" ] || fail "every ledger row unchanged by the downs" "ledger rows differ after the downs"
got="$(q "select sum(quantity) from public.credit_ledger where membership_id = '$MSHIP'")"
[ "$got" = 9 ] || fail "every ledger row unchanged by the downs" "balance after the downs = $got, want 9"
pass "every ledger row unchanged by the downs (balance 9)"

got="$(snap_rt_md5)"
[ "$got" = "$S_RT" ] || fail "credit_ledger_reserved_types body = 03 snapshot" "md5(prosrc) after the downs = '$got', 03 snapshot = '$S_RT'"
pass "credit_ledger_reserved_types body = 03 snapshot"

got="$(snap_rt_shape)"
[ "$got" = "$S_RT_SHAPE" ] || fail "credit_ledger_reserved_types definer/search_path/language = 03 snapshot" "after the downs '$got', 03 snapshot '$S_RT_SHAPE'"
pass "credit_ledger_reserved_types definer/search_path/language = 03 snapshot"

got="$(snap_rt_grants)"
[ "$got" = "$S_RT_GRANTS" ] || fail "credit_ledger_reserved_types EXECUTE grants = 03 snapshot" "after the downs '$got', 03 snapshot '$S_RT_GRANTS'"
pass "credit_ledger_reserved_types EXECUTE grants = 03 snapshot"

got="$(snap_shape)"
[ "$got" = "$S_SHAPE" ] || fail "credit_ledger_shape = 03 snapshot" "after the downs '$got', 03 snapshot '$S_SHAPE'"
pass "credit_ledger_shape = 03 snapshot"

got="$(snap_lh)"
[ "$got" = "$S_LH" ] || fail "ledger_history columns + reloptions (security_invoker) = 03 snapshot" "after the downs '$got', 03 snapshot '$S_LH'"
pass "ledger_history columns + reloptions (security_invoker) = 03 snapshot"

got="$(snap_lh_def)"
[ "$got" = "$S_LH_DEF" ] || fail "ledger_history definition = 03 snapshot" "after the downs '$got', 03 snapshot '$S_LH_DEF'"
pass "ledger_history definition = 03 snapshot"

got="$(snap_lh_acl)"
[ "$got" = "$S_LH_ACL" ] || fail "ledger_history grants = 03 snapshot" "relacl after the downs '$got', 03 snapshot '$S_LH_ACL'"
pass "ledger_history grants = 03 snapshot"

got="$(snap_cl_cols)"
[ "$got" = "$S_CL_COLS" ] || fail "credit_ledger columns = 03 snapshot" "after the downs '$got', 03 snapshot '$S_CL_COLS'"
pass "credit_ledger columns = 03 snapshot"

got="$(snap_cl_cons)"
[ "$got" = "$S_CL_CONS" ] || fail "credit_ledger constraints (all validated) = 03 snapshot" "after the downs '$got', 03 snapshot '$S_CL_CONS'"
pass "credit_ledger constraints (all validated) = 03 snapshot"

got="$(snap_cl_idx)"
[ "$got" = "$S_CL_IDX" ] || fail "credit_ledger indexes = 03 snapshot" "after the downs '$got', 03 snapshot '$S_CL_IDX'"
pass "credit_ledger indexes = 03 snapshot"

got="$(snap_cl_trg)"
[ "$got" = "$S_CL_TRG" ] || fail "credit_ledger triggers = 03 snapshot" "after the downs '$got', 03 snapshot '$S_CL_TRG'"
pass "credit_ledger triggers = 03 snapshot"

# Behaviour = 03: a debit is reserved again (the 04 debit path is gone).
if out="$(q "insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity)
             values ('$MSHIP', '$MEM', '$CEN', 'debit', -1)" 2>&1)"; then
  fail "a new debit is rejected as reserved again (03 rule)" "a debit insert succeeded after the downs"
fi
case "$out" in
  *"credit_ledger: entry type reserved"*) pass "a new debit is rejected as reserved again (03 rule)" ;;
  *) fail "a new debit is rejected as reserved again (03 rule)" "unexpected error: $out" ;;
esac

# --- 7. repair, then re-up (back to a clean stack with every migration) --------------------------------------------
out="$(supabase migration repair --local --status reverted "${VERSIONS_04[@]}" 2>&1)" \
  || fail "migration repair marks the 04 versions reverted" "$out"
pass "migration repair marks the 04 versions reverted"
supabase db reset --local >/dev/null 2>&1 || fail "final supabase db reset re-applies 04" "supabase db reset failed"
[ "$(q "select to_regclass('public.visits') is not null and to_regclass('public.credit_ledger') is not null")" = t ] \
  || fail "final supabase db reset re-applies 04" "public.visits missing after the final reset"
pass "final supabase db reset re-applies 04"
echo "1..$n"
