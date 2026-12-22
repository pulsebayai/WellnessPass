#!/usr/bin/env bash
# 07-B step B7 (AC-B12; 07-B spec "Down scripts", Test strategy §6; owner B-3 (a), 15 Dec 14:56): the 07-B downs
# (M5 → M4) restore the 07-A database on a stack with a member visit and no guest visit; M4.down refuses (55000) and
# changes nothing once a guest visit exists; M4 + M5 re-apply cleanly.
# Sequence (spec §6 steps 1–5):
#   1. guard first: DB_URL must be the local stack (127.0.0.1 / localhost), else FAIL before any psql call;
#      `supabase db reset --version 20261212000003` (07-A M3); snapshot F07A: md5 + attributes + EXECUTE of
#      queue_cancel_visit, queue_refund_visit, close_stale_visits, visits_check_complete, orders_before_insert,
#      visits_before_update; columns + reloptions + pg_get_viewdef + grants of staff_queue, staff_unserved_visits,
#      console_audit_events (23 / 23 / 18 columns); constraints of visits / orders; nullability of
#      visits.membership_id, visits.user_id, orders.user_id; no type visit_kind; the whole-catalog fingerprint of
#      public + private (05/06/07_down.test.sh query);
#   2. up M4 then M5, each `psql -1 -f`, + `migration repair --status applied`; non-vacuity: every snapshot object
#      differs; one member visit through member_check_in (cancelled with refund by staff through the M5
#      queue_cancel_visit, so no active visit is left for the re-created cron job); pg_depend: nothing depends on the
#      three views (control: the same query finds staff_queue among the dependants of public.visits);
#   3. M5.down → queue_create_guest_visit gone, the three views = F07A (23 / 23 / 18 columns, definition, grants), the
#      three M5 functions = F07A; M4.down → the six functions, constraints and nullability = F07A, no visit_kind;
#      catalog = F07A; the member visit is kept and no row changed or was deleted;
#   4. refusal: re-up M4 + M5, one guest visit through queue_create_guest_visit (cancelled without refund in the same
#      transaction), M5.down (catalog = the step-3 post-M5.down catalog), then M4.down → non-zero exit with SQLSTATE
#      55000 and the guard text; catalog after it = the post-M5.down catalog (column kind, constraints, type) and every
#      row unchanged (the guest visit is still there): "changes nothing";
#   5. `migration repair --status reverted` + `supabase db reset --version <M5>` (clean re-up): catalog = F07B (the
#      07-B up fingerprint); final plain `supabase db reset` with an object check.
# Local ephemeral stack only (CI db job, after 07_down.test.sh; each reset re-creates the 05 M3 cron job, so the next CI
# step switches it off again). Writes data: refuses any non-local DB before any psql call. Test data: staff
# +91 90000 07092, member +91 90000 67092 (D-38 pool; docs/test-data.md); the stack is reset after. TAP output with a
# fixed plan; any missing line fails the run.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

PLAN=29
V07A=20261212000003
V4=20261215000001
V5=20261215000002
M4_UP="$root/supabase/migrations/${V4}_guest_visits.sql"
M5_UP="$root/supabase/migrations/${V5}_guest_functions.sql"
DOWN_DIR="$root/supabase/migrations/down"
M4_DOWN="$DOWN_DIR/${V4}_guest_visits.down.sql"
M5_DOWN="$DOWN_DIR/${V5}_guest_functions.down.sql"
GUARD_TEXT='M4 down refused: guest visits exist (one-way; fix forward)'

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
# Host-anchored (07_down precedent): the authority's host must be 127.0.0.1 or localhost.
if ! [[ "$DB_URL" =~ ^postgres(ql)?://[^@/?#]*@(127\.0\.0\.1|localhost):[0-9]+(/|$) ]]; then
  echo "FAIL: 07b_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1
fi

echo "1..$PLAN"
tmp="$(mktemp -d)"
n=0
pass() { n=$((n + 1)); echo "ok $n - 07b_down: $1"; }
fail() { n=$((n + 1)); echo "not ok $n - 07b_down: $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
apply() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -1 -f "$1" 2>&1; }   # one file, one transaction

cleanup() {
  status=$?
  rm -rf "$tmp"
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

command -v psql >/dev/null || fail "psql and supabase CLI available; 07-B up and down files present" "psql is required on the runner"
command -v supabase >/dev/null || fail "psql and supabase CLI available; 07-B up and down files present" "supabase CLI is required on the runner"
for f in "$M4_UP" "$M5_UP" "$M4_DOWN" "$M5_DOWN"; do
  [ -f "$f" ] || fail "psql and supabase CLI available; 07-B up and down files present" "missing ${f#"$root"/}"
done
pass "psql and supabase CLI available; 07-B up and down files present"

FUNCS_M5=("public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)"
          "public.queue_refund_visit(uuid, uuid, text, uuid, text)"
          "private.close_stale_visits()")
FUNCS_M4=("private.visits_check_complete()" "private.orders_before_insert()" "private.visits_before_update()")
FUNCS=("${FUNCS_M5[@]}" "${FUNCS_M4[@]}")
VIEWS=("public.staff_queue" "public.staff_unserved_visits" "public.console_audit_events")
GUEST_FN="public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid)"
# Expected EXECUTE per function (globs; 05/07-A sources): the two queue writers service_role only; the job and the 05
# trigger functions nobody; visits_check_complete (04, revoked from public, anon, authenticated) no client role.
declare -A W_EXEC=(
  ["public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)"]='anon:false,authenticated:false,public:false,service_role:true'
  ["public.queue_refund_visit(uuid, uuid, text, uuid, text)"]='anon:false,authenticated:false,public:false,service_role:true'
  ["private.close_stale_visits()"]='anon:false,authenticated:false,public:false,service_role:false'
  ["private.visits_check_complete()"]='anon:false,authenticated:false,public:false,service_role:*'
  ["private.orders_before_insert()"]='anon:false,authenticated:false,public:false,service_role:false'
  ["private.visits_before_update()"]='anon:false,authenticated:false,public:false,service_role:false'
)

# --- snapshot helpers (07_down.test.sh formats) ----------------------------------------------------------------------
# function: md5(prosrc) | definer | config | volatility | result | language | EXECUTE per role
snap_fn() {
  q "select coalesce((select concat_ws(' | ', md5(p.prosrc), p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''),
                                       p.provolatile::text, pg_get_function_result(p.oid), l.lanname,
                                       (select string_agg(r || ':' || has_function_privilege(r, p.oid, 'EXECUTE')::text, ','
                                                          order by r collate \"C\")
                                          from unnest(array['public', 'anon', 'authenticated', 'service_role']) r))
                        from pg_proc p join pg_language l on l.oid = p.prolang
                       where p.oid = to_regprocedure('$1')), '')"
}
# view: columns in order | reloptions | definition | grants
snap_view() {
  q "select coalesce((select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod), ',' order by a.attnum)
                        from pg_attribute a where a.attrelid = to_regclass('$1') and a.attnum > 0 and not a.attisdropped), '')
            || ' | ' || coalesce((select array_to_string(c.reloptions, ',') from pg_class c where c.oid = to_regclass('$1')), '')
            || ' | ' || coalesce(pg_get_viewdef(to_regclass('$1'), true), '')
            || ' | ' || coalesce((select string_agg(x.g, ',' order by x.g collate \"C\")
                                    from (select case a.grantee when 0 then 'public' else a.grantee::regrole::text end || ':'
                                                 || a.privilege_type || ':' || a.is_grantable::text as g
                                            from pg_class c, aclexplode(c.relacl) a where c.oid = to_regclass('$1')) x), '')"
}
ncols() { q "select count(*) from pg_attribute where attrelid = to_regclass('$1') and attnum > 0 and not attisdropped"; }
lastcol() { q "select attname from pg_attribute where attrelid = to_regclass('$1') and attnum > 0 and not attisdropped order by attnum desc limit 1"; }
# constraints of visits and orders: relation.name validated definition, one per line (regclass text is unqualified:
# public is on the search path)
snap_cons() {
  q "select coalesce(string_agg(c.conrelid::regclass::text || '.' || c.conname || ' ' || c.convalidated::text || ' '
                                || pg_get_constraintdef(c.oid), E'\n'
                                order by c.conrelid::regclass::text collate \"C\", c.conname collate \"C\"), '')
       from pg_constraint c where c.conrelid in ('public.visits'::regclass, 'public.orders'::regclass)"
}
# NOT NULL flags of the three columns M4 makes nullable
snap_null() {
  q "select coalesce(string_agg(c.relname || '.' || a.attname || '=' || a.attnotnull::text, ','
                                order by c.relname collate \"C\", a.attname collate \"C\"), '')
       from pg_attribute a join pg_class c on c.oid = a.attrelid
      where (c.oid = 'public.visits'::regclass and a.attname in ('membership_id', 'user_id'))
         or (c.oid = 'public.orders'::regclass and a.attname = 'user_id')"
}
no_07b_objects() {
  q "select to_regtype('public.visit_kind') is null and to_regprocedure('$GUEST_FN') is null
            and not exists (select 1 from pg_attribute where attrelid = 'public.visits'::regclass and attname = 'kind'
                                                         and not attisdropped)"
}
# Dependants of relation $1 that are not part of it: rewrite rules of other relations (by relation name) and any other
# non-internal pg_depend row (by catalog:oid). The relation's own _RETURN rule and its row type are excluded.
dependants() {
  q "select coalesce(string_agg(distinct coalesce(dc.relname::text, d.classid::regclass::text || ':' || d.objid::text), ','
                                order by coalesce(dc.relname::text, d.classid::regclass::text || ':' || d.objid::text)), '')
       from pg_depend d
       left join pg_rewrite r on d.classid = 'pg_rewrite'::regclass and r.oid = d.objid
       left join pg_class dc on dc.oid = r.ev_class
      where d.refclassid = 'pg_class'::regclass and d.refobjid = to_regclass('$1') and d.deptype <> 'i'
        and not (r.oid is not null and r.ev_class = d.refobjid)"
}

# Whole-catalog fingerprint of public + private (identical to 05/06/07_down.test.sh), one line per object property,
# sorted (C collation). Grantors are left out; extension members are excluded.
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

# Rows of every table the 07-B path writes, in columns that exist both before and after M4 (no visits.kind), so the
# snapshot compares across the downs. Nulls are spelled out (guest visits have null membership and user).
rows() {
  q "select 'v ' || coalesce(string_agg(concat_ws(':', id, coalesce(membership_id::text, '-'), coalesce(user_id::text, '-'),
                                                 center_id, service_day, token_no, status, coalesce(end_reason::text, ''),
                                                 accepted_at, coalesce(ended_at::text, ''), request_id),
                                        ',' order by id), '')
            from public.visits"
  q "select 'o ' || coalesce(string_agg(concat_ws(':', id, visit_id, center_id, coalesce(user_id::text, '-'), kind, state,
                                                 item_code, coalesce(queued_at::text, ''), state_changed_at, created_at),
                                        ',' order by id), '')
            from public.orders"
  q "select 'l ' || coalesce(string_agg(concat_ws(':', id, membership_id, user_id, center_id, entry_type, quantity,
                                                 coalesce(visit_id::text, ''), coalesce(voids_entry_id::text, ''), created_at),
                                        ',' order by id), '')
            from public.credit_ledger"
  q "select 'n ' || coalesce(string_agg(concat_ws(':', entry_id, reason, actor_id, actor_role), ',' order by entry_id), '')
            from public.credit_ledger_notes"
  q "select 'a ' || coalesce(string_agg(concat_ws(':', id, action, object_type, coalesce(object_id::text, ''),
                                                 coalesce(actor_role::text, ''), coalesce(reason, ''),
                                                 md5(coalesce(before::text, '')), md5(coalesce(after::text, ''))),
                                        ',' order by id), '')
            from public.audit_events"
  q "select 'k ' || count(*) from public.idempotency_keys"
}

# --- 1. the 07-A state (F07A) ----------------------------------------------------------------------------------------
out="$(supabase db reset --local --version "$V07A" 2>&1)" || fail "reset to $V07A (07-A M3); no 07-B object" "supabase db reset --version $V07A failed: $out"
[ "$(no_07b_objects)" = t ] || fail "reset to $V07A (07-A M3); no 07-B object" "a 07-B object exists after reset to $V07A"
pass "reset to $V07A (07-A M3); no 07-B object"

declare -A S_FN S_VIEW
for f in "${FUNCS[@]}"; do S_FN[$f]="$(snap_fn "$f")"; done
for v in "${VIEWS[@]}"; do S_VIEW[$v]="$(snap_view "$v")"; done
S_CONS="$(snap_cons)"
S_NULL="$(snap_null)"
fingerprint > "$tmp/f07a"

ok_snap=1; why=''
for f in "${FUNCS[@]}"; do
  w="${W_EXEC[$f]}"
  # shellcheck disable=SC2254
  case "${S_FN[$f]}" in ?*' | '*' | '$w) ;; *) ok_snap=0; why="$why $f='${S_FN[$f]}'" ;; esac
done
for v in "${VIEWS[@]}"; do case "${S_VIEW[$v]}" in ?*' | '*security_invoker=true*' | '?*' | '*authenticated:SELECT*) ;; *) ok_snap=0; why="$why $v" ;; esac; done
[ "$(ncols public.staff_queue)/$(ncols public.staff_unserved_visits)/$(ncols public.console_audit_events)" = 23/23/18 ] \
  || { ok_snap=0; why="$why columns=$(ncols public.staff_queue)/$(ncols public.staff_unserved_visits)/$(ncols public.console_audit_events)"; }
grep -q '^visits\.' <<<"$S_CONS" && grep -q '^orders\.' <<<"$S_CONS" \
  || { ok_snap=0; why="$why constraints='$S_CONS'"; }
[ "$S_NULL" = 'orders.user_id=true,visits.membership_id=true,visits.user_id=true' ] || { ok_snap=0; why="$why nullability='$S_NULL'"; }
[ "$ok_snap" = 1 ] || fail "F07A snapshots: 6 functions (EXECUTE as granted), 3 views (security_invoker, SELECT; 23/23/18 columns), visits/orders constraints, 3 columns NOT NULL" "$why"
pass "F07A snapshots: 6 functions (EXECUTE as granted), 3 views (security_invoker, SELECT; 23/23/18 columns), visits/orders constraints, 3 columns NOT NULL"
fp_lines="$(wc -l < "$tmp/f07a")"
[ "$fp_lines" -gt 200 ] && grep -q '^view public\.staff_queue ' "$tmp/f07a" && ! grep -q 'visit_kind' "$tmp/f07a" \
  || fail "F07A catalog fingerprint non-empty (staff_queue present, no visit_kind)" "$fp_lines lines at $V07A"
pass "F07A catalog fingerprint non-empty (staff_queue present, no visit_kind)"

# --- 2. up M4 then M5 --------------------------------------------------------------------------------------------------
out="$(apply "$M4_UP")" || fail "07-M4 applies (psql -1 -f)" "$out"
pass "07-M4 applies (psql -1 -f)"
out="$(apply "$M5_UP")" || fail "07-M5 applies (psql -1 -f)" "$out"
pass "07-M5 applies (psql -1 -f)"
out="$(supabase migration repair --local --status applied "$V4" "$V5" 2>&1)" \
  || fail "migration repair marks $V4 $V5 applied" "$out"
pass "migration repair marks $V4 $V5 applied"

same=''
for f in "${FUNCS[@]}"; do [ "$(snap_fn "$f")" != "${S_FN[$f]}" ] || same="$same $f"; done
for v in "${VIEWS[@]}"; do [ "$(snap_view "$v")" != "${S_VIEW[$v]}" ] || same="$same $v"; done
[ "$(snap_cons)" != "$S_CONS" ] || same="$same constraints"
[ "$(snap_null)" != "$S_NULL" ] || same="$same nullability"
cols="$(ncols public.staff_queue)/$(ncols public.staff_unserved_visits)/$(ncols public.console_audit_events)"
last="$(lastcol public.staff_queue)/$(lastcol public.staff_unserved_visits)/$(lastcol public.console_audit_events)"
[ -z "$same" ] && [ "$cols" = 24/24/19 ] && [ "$last" = visit_kind/visit_kind/visit_kind ] \
  && [ "$(q "select to_regprocedure('$GUEST_FN') is not null and to_regtype('public.visit_kind') is not null")" = t ] \
  || fail "07-B up changes every snapshot object; views 24/24/19 columns ending in visit_kind; queue_create_guest_visit exists" \
          "unchanged:${same:- none} columns=$cols last=$last"
pass "07-B up changes every snapshot object; views 24/24/19 columns ending in visit_kind; queue_create_guest_visit exists"
fingerprint > "$tmp/f07b"
! cmp -s "$tmp/f07a" "$tmp/f07b" || fail "F07B differs from F07A" "fingerprint after the 07-B up equals F07A"
pass "F07B differs from F07A"

# --- 2b. one member visit through the real functions (as owner) --------------------------------------------------------
SC=00000000-0000-4000-8000-000000007092
MEM=00000000-0000-4000-8000-000000067092
CEN=00000000-0000-4000-8000-0000000c7092
MSHIP=00000000-0000-4000-8000-00000000d792
OB=00000000-0000-4000-8000-00000000f792
TEA=00000000-0000-4000-8000-00000000a794
TMP=00000000-0000-4000-8000-00000000a795
SHK=00000000-0000-4000-8000-00000000a796
H=7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b
q "insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$SC',  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-7092@users.wellnesspass.invalid',  '919000007092'),
     ('$MEM', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-67092@users.wellnesspass.invalid', '919000067092');
   insert into public.profiles (id, display_name, phone_e164) values
     ('$SC',  'E2E Down7b Staff',  '+919000007092'),
     ('$MEM', 'E2E Down7b Member', '+919000067092');
   insert into public.centers (id, slug, name) values ('$CEN', 'e2e-down7b', 'E2E Down7b Center');
   insert into public.role_assignments (user_id, role, center_id) values ('$SC', 'staff', '$CEN');
   insert into public.center_memberships
     (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
      consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
   values ('$MSHIP', '$MEM', '$CEN', '+919000067092', 'E2E Down7b Member', 'active', now(),
           now(), '$SC', 'center_admin', 'r1-draft', '$SC');
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity)
   values ('$OB', '$MSHIP', '$MEM', '$CEN', 'opening_balance', 10);
   insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role)
   values ('$OB', '$MEM', '$CEN', 'E2E down7b paper register', '$SC', 'center_admin');
   insert into public.menu_items (id, center_id, kind, code, label) values
     ('$TEA', '$CEN', 'tea_flavor', 'lemon', 'Lemon'),
     ('$TMP', '$CEN', 'tea_temperature', 'hot', 'Hot'),
     ('$SHK', '$CEN', 'shake', 'vanilla', 'Vanilla');" >/dev/null 2>"$tmp/err" \
  || fail "staff, member, membership (opening balance 10) and menu inserted as owner" "$(cat "$tmp/err")"
pass "staff, member, membership (opening balance 10) and menu inserted as owner"

# One DO block = one transaction: check-in, then staff cancel with refund through the M5 queue_cancel_visit (member
# path), so no active visit is left for the re-created cron job.
q "do \$\$ declare r jsonb; v uuid; begin
     r := public.member_check_in('$MEM', gen_random_uuid(), '$H', 'e2e-down7b', '$TEA', false, '$TMP', '$SHK', null);
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'check-in refused: %', r; end if;
     v := (r->>'visitId')::uuid;
     r := public.queue_cancel_visit('$SC', gen_random_uuid(), '$H', v, 'E2E down7b no-show', true);
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'cancel refused: %', r; end if;
   end \$\$" >/dev/null 2>"$tmp/err" \
  || fail "member visit through member_check_in (kind member), cancelled with refund by staff (M5 queue_cancel_visit); balance 10" "$(cat "$tmp/err")"
got="$(q "select (select string_agg(v.kind || '/' || v.status || '/' || v.end_reason, ',') from public.visits v where v.center_id = '$CEN')
              || ' ' || (select string_agg(entry_type || ':' || n, ',' order by entry_type::text collate \"C\")
                           from (select entry_type, count(*) n from public.credit_ledger where center_id = '$CEN' group by entry_type) e)
              || ' ' || (select sum(quantity) from public.credit_ledger where membership_id = '$MSHIP')")"
[ "$got" = "member/cancelled/staff_cancelled debit:1,opening_balance:1,refund:1 10" ] \
  || fail "member visit through member_check_in (kind member), cancelled with refund by staff (M5 queue_cancel_visit); balance 10" "got '$got'"
pass "member visit through member_check_in (kind member), cancelled with refund by staff (M5 queue_cancel_visit); balance 10"

# pg_depend (spec "Down scripts" [Likely], checked here): M5.down drops and recreates the three views, so nothing may
# depend on them. Control: the same query lists staff_queue among the dependants of public.visits.
deps=''
for v in "${VIEWS[@]}"; do d="$(dependants "$v")"; [ -z "$d" ] || deps="$deps $v<-$d"; done
ctl="$(dependants public.visits)"
[ -z "$deps" ] && grep -Eq '(^|,)staff_queue(,|$)' <<<"$ctl" \
  || fail "pg_depend: no object depends on staff_queue, staff_unserved_visits, console_audit_events (control: staff_queue depends on visits)" \
          "dependants:${deps:- none}; visits control='$ctl'"
pass "pg_depend: no object depends on staff_queue, staff_unserved_visits, console_audit_events (control: staff_queue depends on visits)"

rows > "$tmp/rows_before"
grep -q '^v .*:cancelled:staff_cancelled:' "$tmp/rows_before" && grep -q '^l .*:refund:1:' "$tmp/rows_before" \
  || fail "rows recorded before the downs (the member visit and its refund present)" "visit or refund missing from the snapshot"
pass "rows recorded before the downs (the member visit and its refund present)"

# --- 3. M5.down, then M4.down ------------------------------------------------------------------------------------------
out="$(apply "$M5_DOWN")" || fail "apply down/$(basename "$M5_DOWN") (psql -1 -f)" "$out"
pass "apply down/$(basename "$M5_DOWN") (psql -1 -f)"
fingerprint > "$tmp/f_m5down"
cols="$(ncols public.staff_queue)/$(ncols public.staff_unserved_visits)/$(ncols public.console_audit_events)"
bad_v=''
for v in "${VIEWS[@]}"; do [ "$(snap_view "$v")" = "${S_VIEW[$v]}" ] || bad_v="$bad_v $v"; done
[ "$(q "select to_regprocedure('$GUEST_FN') is null")" = t ] && [ "$cols" = 23/23/18 ] && [ -z "$bad_v" ] \
  || fail "after M5.down queue_create_guest_visit is gone; views 23/23/18 columns and = F07A (definition, security_invoker, grants)" \
          "columns=$cols differing views:${bad_v:- none}"
pass "after M5.down queue_create_guest_visit is gone; views 23/23/18 columns and = F07A (definition, security_invoker, grants)"
for f in "${FUNCS_M5[@]}"; do
  got="$(snap_fn "$f")"
  [ "$got" = "${S_FN[$f]}" ] || fail "after M5.down queue_cancel_visit, queue_refund_visit, close_stale_visits = F07A (body, attributes, EXECUTE)" "$f: '$got', F07A '${S_FN[$f]}'"
done
pass "after M5.down queue_cancel_visit, queue_refund_visit, close_stale_visits = F07A (body, attributes, EXECUTE)"

out="$(apply "$M4_DOWN")" || fail "apply down/$(basename "$M4_DOWN") (psql -1 -f): the guard passes with no guest visit" "$out"
pass "apply down/$(basename "$M4_DOWN") (psql -1 -f): the guard passes with no guest visit"
why=''
for f in "${FUNCS[@]}"; do got="$(snap_fn "$f")"; [ "$got" = "${S_FN[$f]}" ] || why="$why $f='$got'"; done
[ "$(snap_cons)" = "$S_CONS" ] || why="$why constraints: $(diff <(echo "$S_CONS") <(snap_cons) | grep '^[<>]' | head -n 6 | tr '\n' ' ')"
[ "$(snap_null)" = "$S_NULL" ] || why="$why nullability='$(snap_null)'"
[ "$(no_07b_objects)" = t ] || why="$why a 07-B object remains (visit_kind, visits.kind or queue_create_guest_visit)"
[ -z "$why" ] || fail "after M4.down the 6 functions, visits/orders constraints and NOT NULLs = F07A; no visit_kind, no visits.kind" "$why"
pass "after M4.down the 6 functions, visits/orders constraints and NOT NULLs = F07A; no visit_kind, no visits.kind"
fingerprint > "$tmp/f_down"
cmp -s "$tmp/f07a" "$tmp/f_down" || fail "after the downs catalog = F07A (whole fingerprint)" "$(fp_diff "$tmp/f07a" "$tmp/f_down")"
pass "after the downs catalog = F07A (whole fingerprint)"
rows > "$tmp/rows_after_down"
cmp -s "$tmp/rows_before" "$tmp/rows_after_down" \
  || fail "after the downs the member visit is kept and no row changed or was deleted (visits, orders, ledger, notes, audit, keys)" \
          "rows differ: $(diff "$tmp/rows_before" "$tmp/rows_after_down" | cut -c1-300 | head -n 6 | tr '\n' ' ')"
pass "after the downs the member visit is kept and no row changed or was deleted (visits, orders, ledger, notes, audit, keys)"

# --- 4. refusal: a guest visit makes M4.down one-way ------------------------------------------------------------------
out="$(apply "$M4_UP")" || fail "re-up 07-M4 then 07-M5 over the member visit (psql -1 -f each)" "M4: $out"
out="$(apply "$M5_UP")" || fail "re-up 07-M4 then 07-M5 over the member visit (psql -1 -f each)" "M5: $out"
pass "re-up 07-M4 then 07-M5 over the member visit (psql -1 -f each)"

q "do \$\$ declare r jsonb; v uuid; begin
     r := public.queue_create_guest_visit('$SC', gen_random_uuid(), '$H', '$CEN', '$TEA', false, '$TMP', '$SHK');
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'guest refused: %', r; end if;
     v := (r->>'visitId')::uuid;
     r := public.queue_cancel_visit('$SC', gen_random_uuid(), '$H', v, 'E2E down7b guest left', false);
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'guest cancel refused: %', r; end if;
   end \$\$" >/dev/null 2>"$tmp/err" \
  || fail "one guest visit through queue_create_guest_visit (cancelled without refund): kind guest, no ledger row" "$(cat "$tmp/err")"
got="$(q "select count(*) filter (where kind = 'guest') || '/' || count(*) filter (where kind = 'guest' and membership_id is null
                                                                             and user_id is null and status = 'cancelled')
              || '/' || (select count(*) from public.credit_ledger e join public.visits g on g.id = e.visit_id and g.kind = 'guest')
              || '/' || (select count(*) from public.audit_events where action = 'visit.guest_created')
         from public.visits where center_id = '$CEN'")"
[ "$got" = 1/1/0/1 ] || fail "one guest visit through queue_create_guest_visit (cancelled without refund): kind guest, no ledger row" "guest/shape/ledger/audit = '$got'"
pass "one guest visit through queue_create_guest_visit (cancelled without refund): kind guest, no ledger row"

out="$(apply "$M5_DOWN")" || fail "M5.down applies again with a guest visit; catalog = the step-3 post-M5.down catalog" "$out"
fingerprint > "$tmp/f_m5down2"
cmp -s "$tmp/f_m5down" "$tmp/f_m5down2" \
  || fail "M5.down applies again with a guest visit; catalog = the step-3 post-M5.down catalog" "$(fp_diff "$tmp/f_m5down" "$tmp/f_m5down2")"
pass "M5.down applies again with a guest visit; catalog = the step-3 post-M5.down catalog"
rows > "$tmp/rows_guest"

rc=0
out="$(apply "$M4_DOWN")" || rc=$?
case "$rc|$out" in
  0'|'*) fail "M4.down refused with a guest visit: non-zero exit, SQLSTATE 55000 and the guard text" "M4.down succeeded (exit 0): $out" ;;
  *"ERROR:  55000: $GUARD_TEXT"*) pass "M4.down refused with a guest visit: non-zero exit, SQLSTATE 55000 and the guard text" ;;
  *) fail "M4.down refused with a guest visit: non-zero exit, SQLSTATE 55000 and the guard text" "exit $rc, got '$(head -c 400 <<<"$out")'" ;;
esac

fingerprint > "$tmp/f_refused"
cmp -s "$tmp/f_m5down2" "$tmp/f_refused" \
  && grep -q '^col public\.visits\.kind visit_kind notnull=true ' "$tmp/f_refused" \
  && grep -q '^con public\.visits visits_kind_shape ' "$tmp/f_refused" \
  && grep -q '^type public\.visit_kind e member,guest$' "$tmp/f_refused" \
  || fail "after the refusal catalog = the post-M5.down catalog (visits.kind, visits_kind_shape, type visit_kind present)" \
          "$(fp_diff "$tmp/f_m5down2" "$tmp/f_refused")"
pass "after the refusal catalog = the post-M5.down catalog (visits.kind, visits_kind_shape, type visit_kind present)"
rows > "$tmp/rows_refused"
cmp -s "$tmp/rows_guest" "$tmp/rows_refused" && grep -Eq '^v .*:-:-:' "$tmp/rows_refused" \
  || fail "after the refusal every row unchanged (the guest visit, its orders and audit rows still there)" \
          "$(diff "$tmp/rows_guest" "$tmp/rows_refused" | cut -c1-300 | head -n 6 | tr '\n' ' ')"
pass "after the refusal every row unchanged (the guest visit, its orders and audit rows still there)"

# --- 5. clean re-up at the M5 version, then a full reset ---------------------------------------------------------------
out="$(supabase migration repair --local --status reverted "$V5" "$V4" 2>&1)" \
  || fail "migration repair marks $V5 $V4 reverted" "$out"
pass "migration repair marks $V5 $V4 reverted"
out="$(supabase db reset --local --version "$V5" 2>&1)" || fail "supabase db reset --version $V5 re-applies 07-B: catalog = F07B" "$out"
fingerprint > "$tmp/f_reup"
cmp -s "$tmp/f07b" "$tmp/f_reup" || fail "supabase db reset --version $V5 re-applies 07-B: catalog = F07B" "$(fp_diff "$tmp/f07b" "$tmp/f_reup")"
pass "supabase db reset --version $V5 re-applies 07-B: catalog = F07B"
supabase db reset --local >/dev/null 2>&1 || fail "final full reset (all migrations): 07-B objects present" "supabase db reset failed"
[ "$(q "select exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'queue_create_guest_visit') and to_regtype('public.visit_kind') is not null
               and exists (select 1 from pg_attribute where attrelid = 'public.visits'::regclass and attname = 'kind'
                                                         and not attisdropped)")" = t ] \
  || fail "final full reset (all migrations): 07-B objects present" "07-B objects missing after the full reset"
pass "final full reset (all migrations): 07-B objects present"

[ "$n" = "$PLAN" ] || { echo "not ok $((n + 1)) - 07b_down: TAP plan: ran $n tests, planned $PLAN"; echo "FAIL: plan mismatch"; exit 1; }
