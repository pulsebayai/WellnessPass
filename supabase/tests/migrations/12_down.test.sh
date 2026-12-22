#!/usr/bin/env bash
# 12 step S2 (12 spec "Down test" decision 6 (a), Test strategy §5; plan S2, decision P-3, architect review I-1/I-2):
# the 12 down (down/20261223000001_platform_admins.down.sql) restores the base catalog exactly, keeps a platform admin
# added through 12 active with its audit row, and 12-M1 re-applies cleanly.
# Base version DERIVED, not hard-coded (P-3): the greatest migration file version in supabase/migrations below
# 20261223000001 (before 10 merges: 20261221000001; after: 20261222000002); no base found -> FAIL.
# Sequence:
#   1. guard first: DB_URL must be the local stack (127.0.0.1 / localhost), else FAIL before any psql call;
#      `supabase db reset --version <base>`; non-vacuity: the five 12 functions absent, audit_reason_required without
#      the four 12 actions; snapshot F-base = the whole-catalog fingerprint of public + private (05..09_down query);
#   2. up 12-M1 (`psql -1 -f`) + `migration repair --status applied`; the five functions: SECURITY DEFINER,
#      search_path="", VOLATILE, language as the spec, EXECUTE service_role only; catalog change F-base -> F12 is
#      exactly five added `fn` lines (the five functions, by name) and the audit_reason_required `con` line replaced
#      (no table, column, index, policy, view, sequence or other grant change: AC-1 "nothing else changed");
#   3. one add through admin_add_platform_admin (existing account; actor = a platform admin created here) -> ok;
#   4. down -> the five functions gone; catalog = F-base; the added platform admin still active and its
#      role.platform_admin_added audit row intact (byte-equal);
#   5. re-up 12-M1 over that data -> catalog = F12;
#   6. `migration repair --status reverted` + `supabase db reset --version 20261223000001` -> catalog = F12; final
#      plain `supabase db reset` checked BY NAME (the five functions present, the four 12 actions in
#      audit_reason_required), so later features (11) never edit this file.
# Local ephemeral stack only (CI db job; wired in plan S8; each reset re-creates the 05 M3 cron job, so the next CI
# step switches it off again). Writes data: refuses any non-local DB before any psql call. Test data: two people
# +91 90000 51201 / 51202 ("E2E Down12 …", synthetic .invalid emails), no membership, no fixture (docs/test-data.md);
# the stack is reset after. TAP output with a fixed plan; any missing line fails the run.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

PLAN=15
V12=20261223000001
M12_UP="$root/supabase/migrations/${V12}_platform_admins.sql"
M12_DOWN="$root/supabase/migrations/down/${V12}_platform_admins.down.sql"

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
# Host-anchored (07_down precedent): the authority's host must be 127.0.0.1 or localhost.
if ! [[ "$DB_URL" =~ ^postgres(ql)?://[^@/?#]*@(127\.0\.0\.1|localhost):[0-9]+(/|$) ]]; then
  echo "FAIL: 12_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1
fi

echo "1..$PLAN"
tmp="$(mktemp -d)"
n=0
pass() { n=$((n + 1)); echo "ok $n - 12_down: $1"; }
fail() { n=$((n + 1)); echo "not ok $n - 12_down: $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
apply() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -1 -f "$1" 2>&1; }   # one file, one transaction

cleanup() {
  status=$?
  rm -rf "$tmp"
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

# P-3: the base is the newest migration below 12-M1, whatever merged before 12.
BASE="$(ls "$root/supabase/migrations" | sed -n 's/^\([0-9]\{14\}\)_.*\.sql$/\1/p' | awk -v v="$V12" '$1 < v' | sort | tail -n 1)"

T1="psql and supabase CLI available; 12-M1 up and down files present; base version derived ($BASE)"
command -v psql >/dev/null || fail "$T1" "psql is required on the runner"
command -v supabase >/dev/null || fail "$T1" "supabase CLI is required on the runner"
for f in "$M12_UP" "$M12_DOWN"; do
  [ -f "$f" ] || fail "$T1" "missing ${f#"$root"/}"
done
[[ "$BASE" =~ ^[0-9]{14}$ ]] || fail "$T1" "no migration version below $V12 found in supabase/migrations"
pass "$T1"

SIGS=(
  'private.platform_admin_actor_live(uuid)'
  'public.admin_check_platform_admin_add(uuid)'
  'public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text)'
  'public.admin_remove_platform_admin(uuid, uuid, text, uuid, text)'
  'public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text)'
)
NEW_ACTIONS="'role.platform_admin_added','account.platform_admin_created','role.platform_admin_removed','account.platform_admin_pin_reset'"
# how many of the five 12 functions exist
fn_count() {
  local s c=0
  for s in "${SIGS[@]}"; do
    [ "$(q "select to_regprocedure('$s') is not null")" = t ] && c=$((c + 1))
  done
  echo "$c"
}
# how many of the four 12 actions audit_reason_required names
check_new_actions() {
  q "select count(*) from regexp_matches(
            (select pg_get_constraintdef(c.oid) from pg_constraint c
              where c.conrelid = 'public.audit_events'::regclass and c.conname = 'audit_reason_required'),
            '''([a-z_]+\.[a-z_]+)''', 'g') m
      where m[1] in ($NEW_ACTIONS)"
}
# definer | search_path | volatility | language | EXECUTE per role, one line per function
fn_attrs() {
  local s
  for s in "${SIGS[@]}"; do
    q "select coalesce((select '$s ' || p.prosecdef::text || ' | ' || coalesce(array_to_string(p.proconfig, ','), '')
                              || ' | ' || p.provolatile::text || ' | ' || l.lanname || ' | '
                              || (select string_agg(r || ':' || has_function_privilege(r, p.oid, 'EXECUTE')::text,
                                                    ',' order by r collate \"C\")
                                    from unnest(array['public', 'anon', 'authenticated', 'service_role']) r)
                         from pg_proc p join pg_language l on l.oid = p.prolang
                        where p.oid = to_regprocedure('$s')), '$s missing')"
  done
}

# Whole-catalog fingerprint of public + private (identical to 05/06/07/07b/08b/09_down.test.sh), one line per object
# property, sorted (C collation). `fn` lines name public functions without the schema (regprocedure text under the
# default search_path), hence the optional `(public\.)?` in the greps below. Grantors are left out; extension members are excluded.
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
     select line from (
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
     ) f order by line collate \"C\""
}
fp_diff() { diff "$1" "$2" | grep '^[<>]' | cut -c1-240 | head -n 12 | tr '\n' ' '; }

# --- 1. the base state (F-base) ----------------------------------------------------------------------------------------
T2="reset to the base $BASE; none of the five 12 functions exists"
out="$(supabase db reset --local --version "$BASE" 2>&1)" || fail "$T2" "supabase db reset --version $BASE failed: $out"
[ "$(fn_count)" = 0 ] || fail "$T2" "$(fn_count) of the five 12 functions exist at $BASE"
pass "$T2"

fingerprint > "$tmp/fbase"
fp_lines="$(wc -l < "$tmp/fbase")"
T3="F-base catalog fingerprint non-empty (admin_remove_role present, no 12 function); audit_reason_required names none of the four 12 actions"
got="$(check_new_actions)"
[ "$fp_lines" -gt 200 ] && grep -Eq '^fn (public\.)?admin_remove_role\(' "$tmp/fbase" \
  && ! grep -Eq '^fn (public\.)?admin_(add|remove|reset)_platform_admin' "$tmp/fbase" \
  && ! grep -Eq '^fn private\.platform_admin_actor_live\(' "$tmp/fbase" \
  && [ "$got" = 0 ] \
  || fail "$T3" "$fp_lines lines at $BASE; 12 actions in the CHECK: '$got'"
pass "$T3"

# --- 2. up 12-M1 -------------------------------------------------------------------------------------------------------
out="$(apply "$M12_UP")" || fail "12-M1 applies (psql -1 -f)" "$out"
pass "12-M1 applies (psql -1 -f)"
out="$(supabase migration repair --local --status applied "$V12" 2>&1)" || fail "migration repair marks $V12 applied" "$out"
pass "migration repair marks $V12 applied"

T6='the five 12 functions: SECURITY DEFINER, search_path="", VOLATILE, language as the spec, EXECUTE service_role only'
EXEC='anon:false,authenticated:false,public:false,service_role:true'
want="${SIGS[0]} true | search_path=\"\" | v | sql | $EXEC
${SIGS[1]} true | search_path=\"\" | v | plpgsql | $EXEC
${SIGS[2]} true | search_path=\"\" | v | plpgsql | $EXEC
${SIGS[3]} true | search_path=\"\" | v | plpgsql | $EXEC
${SIGS[4]} true | search_path=\"\" | v | plpgsql | $EXEC"
got="$(fn_attrs)"
[ "$got" = "$want" ] || fail "$T6" "got '$(echo "$got" | tr '\n' ';')'"
pass "$T6"

fingerprint > "$tmp/f12"
T7="catalog change F-base -> F12 is exactly the five added fn lines (by name) and the audit_reason_required con line replaced (nothing else)"
diff "$tmp/fbase" "$tmp/f12" | grep '^[<>]' > "$tmp/d_up" || true
ok7=1
[ "$(grep -c '^<' "$tmp/d_up" || true)" = 1 ] || ok7=0
[ "$(grep -Ec '^< con public\.audit_events audit_reason_required ' "$tmp/d_up" || true)" = 1 ] || ok7=0
[ "$(grep -c '^>' "$tmp/d_up" || true)" = 6 ] || ok7=0
[ "$(grep -Ec '^> con public\.audit_events audit_reason_required ' "$tmp/d_up" || true)" = 1 ] || ok7=0
for re in '^> fn private\.platform_admin_actor_live\(uuid\) ' \
          '^> fn (public\.)?admin_check_platform_admin_add\(uuid\) ' \
          '^> fn (public\.)?admin_add_platform_admin\(uuid,uuid,text,text,text,text,uuid,text\) ' \
          '^> fn (public\.)?admin_remove_platform_admin\(uuid,uuid,text,uuid,text\) ' \
          '^> fn (public\.)?admin_reset_platform_admin_pin\(uuid,uuid,text,uuid,text,text\) '; do
  [ "$(grep -Ec "$re" "$tmp/d_up" || true)" = 1 ] || ok7=0
done
[ "$(check_new_actions)" = 4 ] || ok7=0
[ "$ok7" = 1 ] || fail "$T7" "$(cut -c1-200 "$tmp/d_up" | head -n 10 | tr '\n' ' ')"
pass "$T7"

# --- 3. one add through the function (existing account; owner acts as console-admin's service role) ----------------
ACT=00000000-0000-4000-8000-0000000c1201
TGT=00000000-0000-4000-8000-0000000c1202
KEY=00000000-0000-4000-9012-00000000d0a1
T8="one add through admin_add_platform_admin (existing account) -> ok, existingAccount true, one role.platform_admin_added row"
q "insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$ACT', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-51201@users.wellnesspass.invalid', '919000051201'),
     ('$TGT', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-51202@users.wellnesspass.invalid', '919000051202');
   insert into public.profiles (id, display_name, phone_e164) values
     ('$ACT', 'E2E Down12 Admin', '+919000051201'), ('$TGT', 'E2E Down12 Person', '+919000051202');
   insert into public.auth_pins (user_id, pin_hash) values ('$ACT', 'x'), ('$TGT', 'x');
   insert into public.role_assignments (user_id, role, center_id) values ('$ACT', 'platform_admin', null);" \
  >/dev/null 2>"$tmp/err" || fail "$T8" "$(cat "$tmp/err")"
got="$(q "select (r->>'ok') || ' ' || coalesce(r->>'existingAccount', '-') || ' ' || coalesce(r->>'userId', '-')
            from (select public.admin_add_platform_admin('$ACT'::uuid, '$KEY'::uuid, repeat('a', 64), 'E2E down12 add',
                                                         null, '+919000051202', null, null) as r) x" 2>"$tmp/err")" \
  || fail "$T8" "$(cat "$tmp/err")"
added="$(q "select count(*) from public.audit_events where actor_id = '$ACT' and action = 'role.platform_admin_added'")"
[ "$got" = "true true $TGT" ] && [ "$added" = 1 ] || fail "$T8" "reply '$got'; audit rows $added"
pass "$T8"

# the added person's platform_admin row and its audit row, byte for byte
kept() {
  q "select coalesce((select string_agg(to_jsonb(r)::text, ',' order by r.id) from public.role_assignments r
                       where r.user_id = '$TGT' and r.role = 'platform_admin' and r.revoked_at is null), '<none>')
            || ' | ' ||
            coalesce((select string_agg(to_jsonb(a)::text, ',' order by a.id) from public.audit_events a
                       where a.actor_id = '$ACT' and a.action = 'role.platform_admin_added' and a.reason is not null), '<none>')"
}
kept > "$tmp/kept_before"

# --- 4. down -------------------------------------------------------------------------------------------------------
T9="apply down/$(basename "$M12_DOWN") (psql -1 -f); the five 12 functions are gone"
out="$(apply "$M12_DOWN")" || fail "$T9" "$out"
[ "$(fn_count)" = 0 ] || fail "$T9" "$(fn_count) of the five functions still exist"
pass "$T9"
fingerprint > "$tmp/f_down"
cmp -s "$tmp/fbase" "$tmp/f_down" || fail "after the down catalog = F-base (whole fingerprint, CHECK text restored)" "$(fp_diff "$tmp/fbase" "$tmp/f_down")"
pass "after the down catalog = F-base (whole fingerprint, CHECK text restored)"
T11="after the down the platform admin added through 12 is still active and its role.platform_admin_added audit row is intact"
kept > "$tmp/kept_after"
grep -q '<none>' "$tmp/kept_before" && fail "$T11" "nothing to keep (the add wrote no row)"
cmp -s "$tmp/kept_before" "$tmp/kept_after" || fail "$T11" "rows differ after the down"
pass "$T11"

# --- 5. re-up over that data -------------------------------------------------------------------------------------------
T12="re-up 12-M1 over the data (psql -1 -f): catalog = F12"
out="$(apply "$M12_UP")" || fail "$T12" "$out"
fingerprint > "$tmp/f_reup"
cmp -s "$tmp/f12" "$tmp/f_reup" || fail "$T12" "$(fp_diff "$tmp/f12" "$tmp/f_reup")"
pass "$T12"

# --- 6. clean re-up at the 12-M1 version, then a full reset ------------------------------------------------------------
out="$(supabase migration repair --local --status reverted "$V12" 2>&1)" || fail "migration repair marks $V12 reverted" "$out"
pass "migration repair marks $V12 reverted"
out="$(supabase db reset --local --version "$V12" 2>&1)" || fail "supabase db reset --version $V12 re-applies 12-M1: catalog = F12" "$out"
fingerprint > "$tmp/f_reset12"
cmp -s "$tmp/f12" "$tmp/f_reset12" || fail "supabase db reset --version $V12 re-applies 12-M1: catalog = F12" "$(fp_diff "$tmp/f12" "$tmp/f_reset12")"
pass "supabase db reset --version $V12 re-applies 12-M1: catalog = F12"
T15="final full reset (all migrations), by name: the five 12 functions present; audit_reason_required names the four 12 actions"
supabase db reset --local >/dev/null 2>&1 || fail "$T15" "supabase db reset failed"
[ "$(fn_count)" = 5 ] && [ "$(check_new_actions)" = 4 ] || fail "$T15" "functions $(fn_count)/5; 12 actions in the CHECK $(check_new_actions)/4"
pass "$T15"

[ "$n" = "$PLAN" ] || { echo "not ok $((n + 1)) - 12_down: TAP plan: ran $n tests, planned $PLAN"; echo "FAIL: plan mismatch"; exit 1; }
