#!/usr/bin/env bash
# AC-31 (03 step A7): the 03 downs restore the 02 database.
# - snapshot the 02 objects that 03 replaces or widens, at the last pre-03 migration (20261203000001):
#   md5(prosrc) and definer/config of public.admin_reset_pin, its EXECUTE grants, pg_get_constraintdef of
#   audit_reason_required, and the public.audit_events table grants;
# - apply 03 and nothing newer (`supabase db reset --version <last 03 migration>`; approved test change #26, 04 A3:
#   `migration up` would also apply 04, whose objects depend on 03 ones; the 04 downs have 04_down.test.sh),
#   insert as owner one membership, one opening balance (+ note), one
#   subscription + grant (+ note), one status change and one 03 audit row, so the downs drop tables that hold rows
#   (the D-38 guards fire on DELETE/TRUNCATE, not on DROP);
# - run the 03 downs newest first (psql -X -v ON_ERROR_STOP=1 -1 -f);
# - assert every 03 object is gone and the 02 snapshots match;
# - migration repair --status reverted + `supabase db reset` (stack back to all migrations, no data).
# Local ephemeral stack only (CI db job, after 02_app_role.test.sh). Writes data: refuses any non-local DB before
# any psql call. Test data: personas +91 90000 030xx, member +91 90000 6xxxx (D-38 pool); the stack is reset after.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

PRE03=20261203000001
VERSIONS_03=(20261205000001 20261204000002 20261204000001)   # newest first (M3 = 20261205000001, 03 AC-30 fix F2)
LAST03=20261205000001                                         # #26: the 03 state is reset to this version, not `migration up`
DOWN_DIR="$root/supabase/migrations/down"

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "FAIL: 03_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1 ;;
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

RESET_PIN="public.admin_reset_pin(uuid, uuid, text, uuid, uuid, text, text)"

# 02 snapshots (psql text) -------------------------------------------------------------------------------------
snap_reset_pin_md5() { q "select md5(prosrc) from pg_proc where oid = '$RESET_PIN'::regprocedure"; }
snap_reset_pin_shape() {
  q "select concat_ws(' | ', p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.provolatile::text,
                      pg_get_function_result(p.oid), l.lanname)
       from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = '$RESET_PIN'::regprocedure"
}
snap_reset_pin_grants() {
  q "select string_agg(r || ':' || has_function_privilege(r, '$RESET_PIN', 'EXECUTE')::text, ',' order by r collate \"C\")
       from unnest(array['public', 'anon', 'authenticated', 'service_role']) r"
}
snap_reason_required() {
  q "select pg_get_constraintdef(c.oid) from pg_constraint c
      where c.conrelid = 'public.audit_events'::regclass and c.conname = 'audit_reason_required'"
}
snap_audit_grants() {
  q "select coalesce(string_agg(g.grantee || ':' || g.privilege_type || ':' || g.is_grantable,
                                ',' order by g.grantee collate \"C\", g.privilege_type collate \"C\"), '')
       from information_schema.role_table_grants g
      where g.table_schema = 'public' and g.table_name = 'audit_events'"
}
snap_audit_acl() {
  q "select coalesce(string_agg(x.g, ',' order by x.g collate \"C\"), '')
       from (select case a.grantee when 0 then 'public' else a.grantee::regrole::text end || ':'
                    || a.privilege_type || ':' || a.is_grantable::text as g
               from pg_class c, aclexplode(c.relacl) a where c.oid = 'public.audit_events'::regclass) x"
}

# --- 1. snapshot at the last pre-03 migration ------------------------------------------------------------------
supabase db reset --local --version "$PRE03" >/dev/null 2>&1 \
  || fail "reset to $PRE03" "supabase db reset --version $PRE03 failed"
[ "$(q "select to_regclass('public.center_memberships') is null")" = t ] \
  || fail "at $PRE03 no 03 table exists" "public.center_memberships exists after reset to $PRE03"
pass "at $PRE03 no 03 table exists"

S_MD5="$(snap_reset_pin_md5)"
S_SHAPE="$(snap_reset_pin_shape)"
S_GRANTS="$(snap_reset_pin_grants)"
S_REASON="$(snap_reason_required)"
S_AUDIT="$(snap_audit_grants)"
S_AUDIT_ACL="$(snap_audit_acl)"
[ -n "$S_MD5" ] && [ -n "$S_SHAPE" ] && [ -n "$S_GRANTS" ] && [ -n "$S_REASON" ] && [ -n "$S_AUDIT_ACL" ] \
  || fail "02 snapshots taken" "an empty snapshot at $PRE03 (md5='$S_MD5' reason='$S_REASON' acl='$S_AUDIT_ACL')"
pass "02 snapshots taken"

# --- 2. apply 03 (and nothing newer) and add rows ----------------------------------------------------------------
# #26: reset to the last 03 migration instead of `migration up`, which now applies 04 too (04 objects depend on
# 03 ones, so the 03 downs would hit them). Snapshots from step 1 are psql text, so the reset does not touch them.
out="$(supabase db reset --local --version "$LAST03" 2>&1)" || fail "reset to $LAST03 applies 03" "supabase db reset --version $LAST03 failed: $out"
[ "$(q "select to_regclass('public.center_memberships') is not null and to_regclass('public.credit_ledger') is not null")" = t ] \
  || fail "reset to $LAST03 applies 03" "03 tables missing after reset to $LAST03"
pass "reset to $LAST03 applies 03"
[ "$(q "select to_regclass('public.visits') is null")" = t ] \
  || fail "at $LAST03 no 04 object exists (public.visits absent)" "public.visits exists after reset to $LAST03"
pass "at $LAST03 no 04 object exists (public.visits absent)"
# Non-vacuous: the 03 up really changes the 02 objects the downs must restore (admin_reset_pin checked in step 5,
# after the restore cases, so a missing O-2 replacement still lets every other case report).
M2_MD5="$(snap_reset_pin_md5)"
[ "$(snap_reason_required)" != "$S_REASON" ] \
  || fail "03 up widens audit_reason_required" "audit_reason_required after the 03 up equals the 02 definition"
pass "03 up widens audit_reason_required"

CA=00000000-0000-4000-8000-000000003091
MEM=00000000-0000-4000-8000-000000063091
CEN=00000000-0000-4000-8000-0000000c3091
MSHIP=00000000-0000-4000-8000-00000000d391
SUB=00000000-0000-4000-8000-00000000e391
OB=00000000-0000-4000-8000-00000000f391
GR=00000000-0000-4000-8000-00000000f392
q "insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$CA',  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3091@users.wellnesspass.invalid',  '919000003091'),
     ('$MEM', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-63091@users.wellnesspass.invalid', '919000063091');
   insert into public.profiles (id, display_name, phone_e164) values
     ('$CA',  'E2E Down3 Admin',  '+919000003091'),
     ('$MEM', 'E2E Down3 Member', '+919000063091');
   insert into public.centers (id, slug, name) values ('$CEN', 'e2e-down3', 'E2E Down3 Center');
   insert into public.role_assignments (user_id, role, center_id) values ('$CA', 'center_admin', '$CEN');
   insert into public.center_memberships
     (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
      consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
   values ('$MSHIP', '$MEM', '$CEN', '+919000063091', 'E2E Down3 Member', 'paused', now(),
           now(), '$CA', 'center_admin', 'r1-draft', '$CA');
   insert into public.membership_status_changes (membership_id, user_id, center_id, status, reason, actor_id, actor_role)
   values ('$MSHIP', '$MEM', '$CEN', 'paused', 'E2E down3 pause', '$CA', 'center_admin');
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity)
   values ('$OB', '$MSHIP', '$MEM', '$CEN', 'opening_balance', 10);
   insert into public.subscriptions (id, membership_id, user_id, center_id, order_ref, credits, created_by)
   values ('$SUB', '$MSHIP', '$MEM', '$CEN', 'E2E-DOWN3-0001', 5, '$CA');
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity, subscription_id, order_ref)
   values ('$GR', '$MSHIP', '$MEM', '$CEN', 'grant', 5, '$SUB', 'E2E-DOWN3-0001');
   insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role) values
     ('$OB', '$MEM', '$CEN', 'E2E down3 paper register', '$CA', 'center_admin'),
     ('$GR', '$MEM', '$CEN', null, '$CA', 'center_admin');
   insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, before, after)
   values ('$CA', 'center_admin', 'credit.opening_balance', 'ledger_entry', '$OB', '$CEN', 'E2E down3 paper register',
           null, '{\"quantity\": 10}'::jsonb);" \
  || fail "03 rows inserted as owner" "could not insert the 03 rows"
got="$(q "select (select count(*) from public.center_memberships) || '/' || (select count(*) from public.credit_ledger)
              || '/' || (select count(*) from public.subscriptions) || '/' || (select count(*) from public.credit_ledger_notes)
              || '/' || (select count(*) from public.membership_status_changes)")"
[ "$got" = "1/2/1/2/1" ] || fail "03 rows inserted as owner" "memberships/ledger/subscriptions/notes/status = $got, want 1/2/1/2/1"
pass "03 rows inserted as owner"

# --- 3. the 03 downs, newest first -----------------------------------------------------------------------------
for v in "${VERSIONS_03[@]}"; do
  f="$(ls "$DOWN_DIR"/"$v"_*.down.sql 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] || fail "apply down for $v" "no $DOWN_DIR/${v}_*.down.sql"
  out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$f" 2>&1)" || fail "apply down/$(basename "$f")" "$out"
  pass "apply down/$(basename "$f")"
done

# --- 4. every 03 object is gone ----------------------------------------------------------------------------------
left_rel="$(q "select coalesce(string_agg(c.relname, ',' order by c.relname collate \"C\"), '')
                 from pg_class c join pg_namespace s on s.oid = c.relnamespace
                where s.nspname = 'public' and c.relname in
                  ('center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes',
                   'membership_status_changes', 'member_roster', 'my_memberships', 'ledger_history',
                   'member_reset_permission')")"
[ -z "$left_rel" ] || fail "every 03 object gone: 5 tables, 4 views" "still there: $left_rel"
pass "every 03 object gone: 5 tables, 4 views"

left_typ="$(q "select coalesce(string_agg(t.typname, ',' order by t.typname collate \"C\"), '')
                 from pg_type t join pg_namespace s on s.oid = t.typnamespace
                where s.nspname = 'public' and t.typname in ('membership_status', 'ledger_entry_type')")"
[ -z "$left_typ" ] || fail "every 03 object gone: 2 types" "still there: $left_typ"
pass "every 03 object gone: 2 types"

left_fn="$(q "select coalesce(string_agg(s.nspname || '.' || p.proname, ',' order by s.nspname collate \"C\", p.proname collate \"C\"), '')
                from pg_proc p join pg_namespace s on s.oid = p.pronamespace
               where (s.nspname = 'private' and p.proname in
                       ('my_member_center_ids', 'reset_pin_decision', 'can_reset_pin',
                        'credit_ledger_before_insert', 'credit_ledger_reserved_types', 'subscriptions_before_update',
                        'center_memberships_before_update', 'history_immutable'))
                  or (s.nspname = 'public' and p.proname in
                       ('admin_check_member', 'admin_create_or_attach_member', 'admin_update_member_name',
                        'admin_set_membership_status', 'admin_record_grant', 'admin_record_opening_balance',
                        'admin_void_entry'))")"
[ -z "$left_fn" ] || fail "every 03 object gone: 3 helpers, 7 admin_* functions, 5 trigger functions" "still there: $left_fn"
pass "every 03 object gone: 3 helpers, 7 admin_* functions, 5 trigger functions"

left_pol="$(q "select coalesce(string_agg(tablename || '.' || policyname, ',' order by policyname collate \"C\"), '')
                 from pg_policies where schemaname = 'public'
                  and policyname in ('centers_select_member', 'auth_pins_select_members')")"
[ -z "$left_pol" ] || fail "every 03 object gone: policies centers_select_member, auth_pins_select_members" "still there: $left_pol"
pass "every 03 object gone: policies centers_select_member, auth_pins_select_members"

left_con="$(q "select count(*) from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_id_phone_key'")"
[ "$left_con" = 0 ] || fail "every 03 object gone: constraint profiles_id_phone_key" "profiles_id_phone_key still exists"
pass "every 03 object gone: constraint profiles_id_phone_key"

# --- 5. the 02 objects equal their snapshots -----------------------------------------------------------------------
got="$(snap_reset_pin_md5)"
[ "$got" = "$S_MD5" ] || fail "admin_reset_pin md5 = 02 snapshot" "md5(prosrc) after the downs = '$got', 02 snapshot = '$S_MD5'"
pass "admin_reset_pin md5 = 02 snapshot"

got="$(snap_reset_pin_shape)"
[ "$got" = "$S_SHAPE" ] || fail "admin_reset_pin definer/search_path/result = 02 snapshot" "after the downs '$got', 02 snapshot '$S_SHAPE'"
pass "admin_reset_pin definer/search_path/result = 02 snapshot"

got="$(snap_reset_pin_grants)"
[ "$got" = "$S_GRANTS" ] || fail "admin_reset_pin EXECUTE grants = 02 snapshot" "after the downs '$got', 02 snapshot '$S_GRANTS'"
pass "admin_reset_pin EXECUTE grants = 02 snapshot"

got="$(snap_reason_required)"
[ "$got" = "$S_REASON" ] || fail "audit_reason_required = 02 snapshot" "after the downs '$got', 02 snapshot '$S_REASON'"
pass "audit_reason_required = 02 snapshot"

got="$(snap_audit_grants)"
[ "$got" = "$S_AUDIT" ] || fail "audit_events grants = 02 snapshot" "after the downs '$got', 02 snapshot '$S_AUDIT'"
got="$(snap_audit_acl)"
[ "$got" = "$S_AUDIT_ACL" ] || fail "audit_events grants = 02 snapshot" "relacl after the downs '$got', 02 snapshot '$S_AUDIT_ACL'"
pass "audit_events grants = 02 snapshot"

[ "$M2_MD5" != "$S_MD5" ] \
  || fail "03 up had replaced admin_reset_pin (O-2), so the md5 restore was exercised" \
          "md5(prosrc) after the 03 up = 02 snapshot '$S_MD5': M2 does not replace admin_reset_pin, so the down's restore is unproven"
pass "03 up had replaced admin_reset_pin (O-2), so the md5 restore was exercised"

# --- 6. back to a clean stack ------------------------------------------------------------------------------------
out="$(supabase migration repair --local --status reverted "${VERSIONS_03[@]}" 2>&1)" \
  || fail "migration repair marks the 03 versions reverted" "$out"
pass "migration repair marks the 03 versions reverted"
supabase db reset --local >/dev/null 2>&1 || fail "final supabase db reset" "supabase db reset failed"
pass "final supabase db reset"
echo "1..$n"
