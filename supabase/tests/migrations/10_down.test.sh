#!/usr/bin/env bash
# 10 step S4 (10 spec "Down scripts" Down test O-4 (a), AC-1 re-apply, AC-16; Test strategy §2; plan S4): the 10 downs
# (down/20261222000002_shake_ice_orders.down.sql, then down/20261222000001_shake_ice_kind.down.sql) restore the 09
# catalog except the enum value 'shake_ice' (Postgres cannot drop it), M2.down refuses (55000) while an order holds an
# ice choice, and 10-M1 + 10-M2 re-apply cleanly (M1 over a type that still holds the value = no-op).
# Sequence:
#   1. guard first: DB_URL must be the local stack (127.0.0.1 / localhost), else FAIL before any psql call;
#      `supabase db reset --version 20261221000001` (09-M1); snapshot F09 = the whole-catalog fingerprint of
#      public + private (05/06/07/07b/08b/09_down.test.sh query);
#   2. up 10-M1 and 10-M2 by separate `psql -1 -f` (M1 commits before M2 uses the value) + `migration repair --status
#      applied`; catalog change F09 -> F10 = exactly the spec objects (enum value, 3 orders columns, orders_ice_fk,
#      orders_shape text, 2 trigger fns, member_check_in and queue_create_guest_visit re-created with a trailing uuid,
#      admin_set_menu_item_active body, 3 views each + ice_label); both new signatures EXECUTE service_role only;
#   3. on a throwaway center `e2e-tmp-down10` with two ice items, one pool-member check-in with ice through
#      member_check_in -> M2.down refused (55000, guard text), catalog = F10 and every row unchanged;
#   4. `supabase db reset --version 20261222000002` (up state, no ice order) -> F10; M2.down then M1.down -> catalog =
#      F09 except the retained enum value; re-up M1 (catalog unchanged: no-op) then M2 -> F10;
#   5. `migration repair --status reverted` + `supabase db reset --version 20261222000002` -> F10; final plain
#      `supabase db reset` with an object check by name (proname / proargnames / column names, not signatures, so
#      later features need not edit it).
# Local ephemeral stack only (CI db job, after 09_down.test.sh; each reset re-creates the 05 M3 cron job, so the next
# CI step switches it off again). Writes data: refuses any non-local DB before any psql call. Test data
# (docs/test-data.md): center e2e-tmp-down10, admin +91 90000 01010 (no membership), member +91 90000 61010 (D-38
# pool); the stack is reset after. TAP output with a fixed plan; any missing line fails the run.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

PLAN=22
V9=20261221000001
V1=20261222000001
V2=20261222000002
M1_UP="$root/supabase/migrations/${V1}_shake_ice_kind.sql"
M1_DOWN="$root/supabase/migrations/down/${V1}_shake_ice_kind.down.sql"
M2_UP="$root/supabase/migrations/${V2}_shake_ice_orders.sql"
M2_DOWN="$root/supabase/migrations/down/${V2}_shake_ice_orders.down.sql"
GUARD_TEXT='10-M2 down refused: orders hold ice choices; fix forward (05 F1)'

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
# Host-anchored (07_down precedent): the authority's host must be 127.0.0.1 or localhost.
if ! [[ "$DB_URL" =~ ^postgres(ql)?://[^@/?#]*@(127\.0\.0\.1|localhost):[0-9]+(/|$) ]]; then
  echo "FAIL: 10_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1
fi

echo "1..$PLAN"
tmp="$(mktemp -d)"
n=0
pass() { n=$((n + 1)); echo "ok $n - 10_down: $1"; }
fail() { n=$((n + 1)); echo "not ok $n - 10_down: $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
apply() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -1 -f "$1" 2>&1; }   # one file, one transaction

cleanup() {
  status=$?
  rm -rf "$tmp"
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

T1="psql and supabase CLI available; 10-M1 and 10-M2 up and down files present"
command -v psql >/dev/null || fail "$T1" "psql is required on the runner"
command -v supabase >/dev/null || fail "$T1" "supabase CLI is required on the runner"
for f in "$M1_UP" "$M1_DOWN" "$M2_UP" "$M2_DOWN"; do
  [ -f "$f" ] || fail "$T1" "missing ${f#"$root"/}"
done
pass "$T1"

# t when no 10 object exists: no 'shake_ice' enum label, no orders.ice_* column, no p_ice_id argument.
no_10_objects() {
  q "select not exists (select 1 from pg_enum where enumtypid = 'public.menu_item_kind'::regtype and enumlabel = 'shake_ice')
        and not exists (select 1 from pg_attribute where attrelid = 'public.orders'::regclass and attname like 'ice\\_%'
                                                     and not attisdropped)
        and not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and 'p_ice_id' = any (proargnames))"
}
# Whole-catalog fingerprint of public + private (identical to 05/06/07/07b/08b/09_down.test.sh), one line per object
# property, sorted (C collation). Multi-line values (pg_get_viewdef, multi-line CHECK and policy texts) are escaped
# losslessly onto one line (\ -> \\, newline -> \n), so every object property is exactly one line and a changed
# view or constraint shows as one `<` and one `>` line in a diff (10 S4 fix: the 05..09 query printed them over
# several lines, so only their inner lines reached the diff). `fn` lines name public functions without the schema (regprocedure text under the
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
# Rows of the tables an ice check-in writes, one line each (md5 of the ordered row JSON); idempotency keys by count.
rows() {
  for t in visits orders credit_ledger credit_ledger_notes menu_items audit_events center_memberships; do
    q "select '$t ' || count(*) || ' ' || md5(coalesce(string_agg(to_jsonb(r)::text, ',' order by r::text collate \"C\"), ''))
         from public.$t r"
  done
  q "select 'idempotency_keys ' || count(*) from public.idempotency_keys"
}

# --- 1. the 09 state (F09) -------------------------------------------------------------------------------------------
T2="reset to $V9 (09-M1); no 10 object (no shake_ice label, no orders.ice_* column, no p_ice_id argument)"
out="$(supabase db reset --local --version "$V9" 2>&1)" || fail "$T2" "supabase db reset --version $V9 failed: $out"
[ "$(no_10_objects)" = t ] || fail "$T2" "a 10 object exists after reset to $V9"
pass "$T2"

fingerprint > "$tmp/f09"
fp_lines="$(wc -l < "$tmp/f09")"
T3="F09 catalog fingerprint non-empty (9-argument member_check_in, 8-argument queue_create_guest_visit, menu_item_kind without shake_ice)"
[ "$fp_lines" -gt 200 ] \
  && grep -Eq '^fn (public\.)?member_check_in\(uuid,uuid,text,text,uuid,boolean,uuid,uuid,integer\) ' "$tmp/f09" \
  && grep -Eq '^fn (public\.)?queue_create_guest_visit\(uuid,uuid,text,uuid,uuid,boolean,uuid,uuid\) ' "$tmp/f09" \
  && grep -Eq '^type public\.menu_item_kind e tea_flavor,tea_temperature,shake$' "$tmp/f09" \
  || fail "$T3" "$fp_lines lines at $V9; $(grep -E '^type public\.menu_item_kind ' "$tmp/f09" || true)"
pass "$T3"

# --- 2. up 10-M1 then 10-M2 (separate transactions) --------------------------------------------------------------------
out="$(apply "$M1_UP")" || fail "10-M1 applies (psql -1 -f, own transaction)" "$out"
pass "10-M1 applies (psql -1 -f, own transaction)"
out="$(apply "$M2_UP")" || fail "10-M2 applies (psql -1 -f, separate transaction after M1 committed)" "$out"
pass "10-M2 applies (psql -1 -f, separate transaction after M1 committed)"
out="$(supabase migration repair --local --status applied "$V1" "$V2" 2>&1)" || fail "migration repair marks $V1 $V2 applied" "$out"
pass "migration repair marks $V1 $V2 applied"

fingerprint > "$tmp/f10"
# Every line of the F09 -> F10 diff, each matched exactly once; nothing else may differ.
WANT_DIFF=(
  '^< type public\.menu_item_kind e tea_flavor,tea_temperature,shake$'
  '^> type public\.menu_item_kind e tea_flavor,tea_temperature,shake,shake_ice$'
  '^> col public\.orders\.ice_id uuid notnull=false '
  '^> col public\.orders\.ice_code text notnull=false '
  '^> col public\.orders\.ice_label text notnull=false '
  '^> con public\.orders orders_ice_fk type=f .*FOREIGN KEY \(ice_id, center_id\) REFERENCES (public\.)?menu_items\(id, center_id\) ON DELETE RESTRICT'
  '^< con public\.orders orders_shape type=c '
  '^> con public\.orders orders_shape type=c .*WHEN .tea.::order_kind THEN .*\(ice_id IS NULL\) AND \(ice_code IS NULL\) AND \(ice_label IS NULL\).*WHEN .shake.::order_kind THEN .*\(\(ice_id IS NULL\) = \(ice_code IS NULL\)\) AND \(\(ice_id IS NULL\) = \(ice_label IS NULL\)\)'
  '^< fn private\.orders_before_insert\(\) '
  '^> fn private\.orders_before_insert\(\) '
  '^< fn private\.orders_before_update\(\) '
  '^> fn private\.orders_before_update\(\) '
  '^< fn (public\.)?member_check_in\(uuid,uuid,text,text,uuid,boolean,uuid,uuid,integer\) '
  '^> fn (public\.)?member_check_in\(uuid,uuid,text,text,uuid,boolean,uuid,uuid,integer,uuid\) '
  '^< fn (public\.)?queue_create_guest_visit\(uuid,uuid,text,uuid,uuid,boolean,uuid,uuid\) '
  '^> fn (public\.)?queue_create_guest_visit\(uuid,uuid,text,uuid,uuid,boolean,uuid,uuid,uuid\) '
  '^< fn (public\.)?admin_set_menu_item_active\('
  '^> fn (public\.)?admin_set_menu_item_active\('
  '^< view public\.staff_queue '
  '^> view public\.staff_queue .*ice_label'
  '^< view public\.staff_unserved_visits '
  '^> view public\.staff_unserved_visits .*ice_label'
  '^< view public\.my_visits '
  '^> view public\.my_visits .*ice_label'
  '^> col public\.staff_queue\.ice_label text '
  '^> col public\.staff_unserved_visits\.ice_label text '
  '^> col public\.my_visits\.ice_label text '
)
T7="catalog change F09 -> F10 is exactly the spec objects (enum value; orders ice_id/ice_code/ice_label, orders_ice_fk, orders_shape; orders_before_insert/update; member_check_in and queue_create_guest_visit + trailing uuid; admin_set_menu_item_active; staff_queue, staff_unserved_visits, my_visits + ice_label)"
diff "$tmp/f09" "$tmp/f10" | grep '^[<>]' > "$tmp/d_up" || true
why=''
for re in "${WANT_DIFF[@]}"; do
  c="$(grep -Ec "$re" "$tmp/d_up" || true)"
  [ "$c" = 1 ] || why="$why [$c x $re]"
done
total="$(wc -l < "$tmp/d_up")"
[ "$total" = "${#WANT_DIFF[@]}" ] || why="$why diff has $total lines, want ${#WANT_DIFF[@]}: $(cut -c1-160 "$tmp/d_up" | tr '\n' ' ' | head -c 3000)"
[ -z "$why" ] || fail "$T7" "$why"
pass "$T7"

T8="after the up the new member_check_in(…, integer, uuid) and queue_create_guest_visit(…, uuid, uuid) are EXECUTE service_role only (not public, anon, authenticated)"
got="$(q "select string_agg(f || ':' || (select string_agg(r || '=' || has_function_privilege(r, to_regprocedure(f), 'EXECUTE')::text,
                                                         ',' order by r collate \"C\")
                                           from unnest(array['public', 'anon', 'authenticated', 'service_role']) r), ' ' order by f)
            from unnest(array['public.member_check_in(uuid,uuid,text,text,uuid,boolean,uuid,uuid,integer,uuid)',
                              'public.queue_create_guest_visit(uuid,uuid,text,uuid,uuid,boolean,uuid,uuid,uuid)']) f")"
want='public.member_check_in(uuid,uuid,text,text,uuid,boolean,uuid,uuid,integer,uuid):anon=false,authenticated=false,public=false,service_role=true public.queue_create_guest_visit(uuid,uuid,text,uuid,uuid,boolean,uuid,uuid,uuid):anon=false,authenticated=false,public=false,service_role=true'
[ "$got" = "$want" ] || fail "$T8" "got '$got'"
pass "$T8"

# --- 3. an ice order makes M2.down one-way -----------------------------------------------------------------------------
ADM=00000000-0000-4000-8000-000000001010
MEM=00000000-0000-4000-8000-000000061010
CEN=00000000-0000-4000-8000-0000000c1010
MSHIP=00000000-0000-4000-8000-00000000d110
OB=00000000-0000-4000-8000-00000000f110
TEA=00000000-0000-4000-8000-00000000a101
TMP=00000000-0000-4000-8000-00000000a102
SHK=00000000-0000-4000-8000-00000000a103
ICE1=00000000-0000-4000-8000-00000000a104
ICE2=00000000-0000-4000-8000-00000000a105
H=1010101010101010101010101010101010101010101010101010101010101010
T9="throwaway center e2e-tmp-down10: center admin, pool member with a membership (opening balance 10), menu with two shake_ice items, inserted as owner"
q "insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$ADM', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1010@users.wellnesspass.invalid',  '919000001010'),
     ('$MEM', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-61010@users.wellnesspass.invalid', '919000061010');
   insert into public.profiles (id, display_name, phone_e164) values
     ('$ADM', 'E2E Down10 Admin',  '+919000001010'),
     ('$MEM', 'E2E Down10 Member', '+919000061010');
   insert into public.centers (id, slug, name) values ('$CEN', 'e2e-tmp-down10', 'E2E Down10 Center');
   insert into public.role_assignments (user_id, role, center_id) values ('$ADM', 'center_admin', '$CEN');
   insert into public.center_memberships
     (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
      consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
   values ('$MSHIP', '$MEM', '$CEN', '+919000061010', 'E2E Down10 Member', 'active', now(),
           now(), '$ADM', 'center_admin', 'r1-draft', '$ADM');
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity)
   values ('$OB', '$MSHIP', '$MEM', '$CEN', 'opening_balance', 10);
   insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role)
   values ('$OB', '$MEM', '$CEN', 'E2E down10 paper register', '$ADM', 'center_admin');
   insert into public.menu_items (id, center_id, kind, code, label) values
     ('$TEA',  '$CEN', 'tea_flavor', 'lemon', 'Lemon'),
     ('$TMP',  '$CEN', 'tea_temperature', 'hot', 'Hot'),
     ('$SHK',  '$CEN', 'shake', 'vanilla', 'Vanilla'),
     ('$ICE1', '$CEN', 'shake_ice', 'with-ice', 'With ice'),
     ('$ICE2', '$CEN', 'shake_ice', 'without-ice', 'Without ice');" >/dev/null 2>"$tmp/err" \
  || fail "$T9" "$(cat "$tmp/err")"
pass "$T9"

T10="one member check-in with ice through member_check_in (10 arguments): shake order holds ice_id/ice_code/ice_label of 'With ice'; balance 9"
q "do \$\$ declare r jsonb; begin
     r := public.member_check_in('$MEM', gen_random_uuid(), '$H', 'e2e-tmp-down10', '$TEA', false, '$TMP', '$SHK', null, '$ICE1');
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'check-in refused: %', r; end if;
   end \$\$" >/dev/null 2>"$tmp/err" || fail "$T10" "$(cat "$tmp/err")"
got="$(q "select (select string_agg(o.kind || ':' || coalesce(o.ice_id::text, '-') || ':' || coalesce(o.ice_code, '-') || ':'
                                    || coalesce(o.ice_label, '-'), ',' order by o.kind::text collate \"C\")
                     from public.orders o where o.center_id = '$CEN')
              || ' ' || (select sum(quantity) from public.credit_ledger where membership_id = '$MSHIP')")"
[ "$got" = "shake:$ICE1:with-ice:With ice,tea:-:-:- 9" ] || fail "$T10" "got '$got'"
pass "$T10"

rows > "$tmp/rows_ice"
rc=0
out="$(apply "$M2_DOWN")" || rc=$?
T11="M2.down refused with an ice order: non-zero exit, SQLSTATE 55000 and the guard text"
case "$rc|$out" in
  0'|'*) fail "$T11" "M2.down succeeded (exit 0): $(head -c 400 <<<"$out")" ;;
  *"ERROR:  55000: $GUARD_TEXT"*) pass "$T11" ;;
  *) fail "$T11" "exit $rc, got '$(head -c 400 <<<"$out")'" ;;
esac

T12="after the refusal catalog = F10 and every row unchanged (the ice order, its visit, debit and audit row still there)"
fingerprint > "$tmp/f_refused"
cmp -s "$tmp/f10" "$tmp/f_refused" || fail "$T12" "$(fp_diff "$tmp/f10" "$tmp/f_refused")"
rows > "$tmp/rows_refused"
cmp -s "$tmp/rows_ice" "$tmp/rows_refused" \
  || fail "$T12" "rows differ: $(diff "$tmp/rows_ice" "$tmp/rows_refused" | cut -c1-200 | head -n 6 | tr '\n' ' ')"
pass "$T12"

# --- 4. fresh up state without an ice order: down M2, down M1, re-up ---------------------------------------------------
T13="supabase db reset --version $V2 (fresh up state): catalog = F10, no order with an ice choice"
out="$(supabase db reset --local --version "$V2" 2>&1)" || fail "$T13" "supabase db reset --version $V2 failed: $out"
fingerprint > "$tmp/f_fresh"
cmp -s "$tmp/f10" "$tmp/f_fresh" || fail "$T13" "$(fp_diff "$tmp/f10" "$tmp/f_fresh")"
[ "$(q "select count(*) from public.orders where ice_id is not null")" = 0 ] || fail "$T13" "an order with an ice choice exists"
pass "$T13"

out="$(apply "$M2_DOWN")" || fail "apply down/$(basename "$M2_DOWN") (psql -1 -f): the guard passes with no ice order" "$out"
pass "apply down/$(basename "$M2_DOWN") (psql -1 -f): the guard passes with no ice order"
fingerprint > "$tmp/f_m2down"
out="$(apply "$M1_DOWN")" || fail "apply down/$(basename "$M1_DOWN") (psql -1 -f): no-op, catalog unchanged by it" "$out"
fingerprint > "$tmp/f_down"
cmp -s "$tmp/f_m2down" "$tmp/f_down" \
  || fail "apply down/$(basename "$M1_DOWN") (psql -1 -f): no-op, catalog unchanged by it" "$(fp_diff "$tmp/f_m2down" "$tmp/f_down")"
pass "apply down/$(basename "$M1_DOWN") (psql -1 -f): no-op, catalog unchanged by it"

T16="after the downs catalog = F09 except the retained enum value (the only difference: menu_item_kind keeps shake_ice)"
diff "$tmp/f09" "$tmp/f_down" | grep '^[<>]' > "$tmp/d_down" || true
printf '%s\n' '< type public.menu_item_kind e tea_flavor,tea_temperature,shake' \
              '> type public.menu_item_kind e tea_flavor,tea_temperature,shake,shake_ice' > "$tmp/d_want"
cmp -s "$tmp/d_want" "$tmp/d_down" || fail "$T16" "$(cut -c1-200 "$tmp/d_down" | head -n 12 | tr '\n' ' ')"
pass "$T16"

T17="re-up 10-M1 over a type that still holds shake_ice (psql -1 -f): no-op, catalog unchanged"
out="$(apply "$M1_UP")" || fail "$T17" "$out"
fingerprint > "$tmp/f_m1reup"
cmp -s "$tmp/f_down" "$tmp/f_m1reup" || fail "$T17" "$(fp_diff "$tmp/f_down" "$tmp/f_m1reup")"
pass "$T17"

T18="re-up 10-M2 (psql -1 -f): catalog = F10"
out="$(apply "$M2_UP")" || fail "$T18" "$out"
fingerprint > "$tmp/f_reup"
cmp -s "$tmp/f10" "$tmp/f_reup" || fail "$T18" "$(fp_diff "$tmp/f10" "$tmp/f_reup")"
pass "$T18"

# --- 5. clean re-up at the 10-M2 version, then a full reset ------------------------------------------------------------
out="$(supabase migration repair --local --status reverted "$V2" "$V1" 2>&1)" || fail "migration repair marks $V2 $V1 reverted" "$out"
pass "migration repair marks $V2 $V1 reverted"
T20="supabase db reset --version $V2 re-applies 10-M1 and 10-M2: catalog = F10"
out="$(supabase db reset --local --version "$V2" 2>&1)" || fail "$T20" "$out"
fingerprint > "$tmp/f_reset10"
cmp -s "$tmp/f10" "$tmp/f_reset10" || fail "$T20" "$(fp_diff "$tmp/f10" "$tmp/f_reset10")"
pass "$T20"

T21="final full reset (all migrations) succeeds"
supabase db reset --local >/dev/null 2>&1 || fail "$T21" "supabase db reset failed"
pass "$T21"
T22="after the full reset the 10 objects exist by name (shake_ice label; orders.ice_id/ice_code/ice_label; orders_ice_fk; p_ice_id on member_check_in and queue_create_guest_visit; ice_label on staff_queue, staff_unserved_visits, my_visits)"
got="$(q "select exists (select 1 from pg_enum where enumtypid = 'public.menu_item_kind'::regtype and enumlabel = 'shake_ice')
             and (select count(*) from pg_attribute where attrelid = 'public.orders'::regclass and not attisdropped
                                                     and attname in ('ice_id', 'ice_code', 'ice_label')) = 3
             and exists (select 1 from pg_constraint where conrelid = 'public.orders'::regclass and conname = 'orders_ice_fk')
             and exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'member_check_in'
                                                and 'p_ice_id' = any (proargnames))
             and exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'queue_create_guest_visit'
                                                and 'p_ice_id' = any (proargnames))
             and (select count(*) from pg_attribute a join pg_class c on c.oid = a.attrelid
                   where c.relnamespace = 'public'::regnamespace and c.relname in ('staff_queue', 'staff_unserved_visits', 'my_visits')
                     and a.attname = 'ice_label' and not a.attisdropped) = 3")"
[ "$got" = t ] || fail "$T22" "a 10 object is missing after the full reset"
pass "$T22"

[ "$n" = "$PLAN" ] || { echo "not ok $((n + 1)) - 10_down: TAP plan: ran $n tests, planned $PLAN"; echo "FAIL: plan mismatch"; exit 1; }
