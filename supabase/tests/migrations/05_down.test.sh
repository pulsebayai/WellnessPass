#!/usr/bin/env bash
# 05 A14 (spec "Down scripts", plan A14, Deviation D-1): the 05 downs restore the 04 database; 05 rows stay.
# - entry state is NOT assumed (04_down.test.sh ends with a full `db reset`): reset to the last 04 migration
#   (20261206000002) and snapshot the 04 objects that 05 replaces: my_visits (columns + reloptions, definition, grants),
#   the policies visits_select / orders_select / menu_items_select, the bodies + attributes + EXECUTE grants of
#   private.credit_ledger_reserved_types / orders_before_insert / orders_before_update / visits_before_update and
#   public.member_check_in, the definitions of credit_ledger_shape, audit_reason_required and orders_queued_time, plus
#   a whole-catalog fingerprint of schemas public + private (relations, columns, constraints, indexes, triggers,
#   policies, views, functions, types, grants; extension members excluded);
# - bring the stack to the 05-up state explicitly: the 05 files via psql (oldest first, one transaction each)
#   + `migration repair --status applied` (04 #7 pattern); 05-M4 (T10 fix #82, contract change #27): fingerprint after
#   M1–M3, then M4; M4 changes the catalog, its down restores the M1–M3 catalog exactly, and it re-applies exactly;
# - non-vacuity guards: every snapshot is non-empty, and at the 05-up state every replaced object differs from its 04
#   snapshot (so each "equal after the downs" check is able to fail); the wp-close-stale-visits job exists;
# - rows written as owner through the real 05 functions, every visit current-day and closed in the same transaction
#   it was created in (architect N-12: the up/reset re-activates the cron job): visit A check-in → staff cancel with
#   refund (visit.cancelled + refund entry); visit B check-in → day close (visit.day_closed) → staff refund
#   (credit.refunded); visit C check-in → advanced to served (visit completed / served);
# - run …03.down → …02.down → …01.down (psql -X -v ON_ERROR_STOP=1 -1 -f);
# - assert every 05 object is gone, the job is unscheduled (pg_cron stays), visits / orders / ledger / notes / audit rows
#   are unchanged, each replaced object equals its 04 snapshot (orders_queued_time: the 04 check, NOT VALID, as the
#   spec says) and the whole catalog equals the 04 fingerprint except that one line; behaviour = 04 (a refund is
#   reserved again; the restored 04 member_check_in accepts a check-in);
# - migration repair --status reverted + `supabase db reset --version <last 05>` (re-up of 01–05 only, no data); the 05
#   objects and the job are back and the catalog equals the 05-up fingerprint (compared at the last 05 version, so later
#   features' migrations do not break it, #27); then a plain `supabase db reset` (all migrations) with an object check.
# Local ephemeral stack only (CI db job, after 04_down.test.sh). Writes data: refuses any non-local DB before any
# psql call. Test data: staff +91 90000 05091, member +91 90000 65091 (D-38 pool); the stack is reset after.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

LAST04=20261206000002
LAST05=20261211000001
VERSIONS_05_UP=(20261210000001 20261210000002 20261210000003 20261211000001)     # oldest first
VERSIONS_05_DOWN=(20261211000001 20261210000003 20261210000002 20261210000001)   # newest first
M4=20261211000001
DOWN_DIR="$root/supabase/migrations/down"

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "FAIL: 05_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1 ;;
esac

tmp="$(mktemp -d)"
n=0
pass() { n=$((n + 1)); echo "ok $n - $1"; }
fail() { n=$((n + 1)); echo "not ok $n - $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }

cleanup() {
  status=$?
  rm -rf "$tmp"
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

command -v psql >/dev/null || fail "psql available" "psql is required on the runner"
command -v supabase >/dev/null || fail "supabase CLI available" "supabase CLI is required on the runner"

MCI="public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer)"
FUNCS=("private.credit_ledger_reserved_types()" "private.orders_before_insert()" "private.orders_before_update()"
       "private.visits_before_update()" "$MCI")
CONS=("public.credit_ledger:credit_ledger_shape" "public.audit_events:audit_reason_required"
      "public.orders:orders_queued_time")
POLS=("visits:visits_select" "orders:orders_select" "menu_items:menu_items_select")

# --- snapshot helpers (psql text) ----------------------------------------------------------------------------------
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
snap_fn_body() { q "select coalesce((select md5(prosrc) from pg_proc where oid = to_regprocedure('$1')), '')"; }
# constraint: validated + definition (pg_get_constraintdef appends NOT VALID for an unvalidated check)
snap_con() {
  q "select coalesce((select c.convalidated::text || ' ' || pg_get_constraintdef(c.oid) from pg_constraint c
                       where c.conrelid = to_regclass('${1%%:*}') and c.conname = '${1#*:}'), '')"
}
snap_pol() {
  q "select coalesce((select concat_ws(' | ', permissive, array_to_string(roles, ','), cmd, coalesce(qual, ''),
                                       coalesce(with_check, ''))
                        from pg_policies where schemaname = 'public' and tablename = '${1%%:*}'
                         and policyname = '${1#*:}'), '')"
}
snap_mv() {
  q "select coalesce((select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod), ',' order by a.attnum)
                        from pg_attribute a
                       where a.attrelid = to_regclass('public.my_visits') and a.attnum > 0 and not a.attisdropped), '')
            || ' | ' ||
            coalesce((select array_to_string(c.reloptions, ',') from pg_class c
                       where c.oid = to_regclass('public.my_visits')), '')"
}
snap_mv_def() { q "select coalesce(pg_get_viewdef(to_regclass('public.my_visits'), true), '')"; }
snap_mv_acl() {
  q "select coalesce(string_agg(x.g, ',' order by x.g collate \"C\"), '')
       from (select case a.grantee when 0 then 'public' else a.grantee::regrole::text end || ':'
                    || a.privilege_type || ':' || a.is_grantable::text as g
               from pg_class c, aclexplode(c.relacl) a where c.oid = to_regclass('public.my_visits')) x"
}

# Whole-catalog fingerprint of public + private, one line per object property, sorted (C collation). Grantors are left
# out; extension members are excluded.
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

# --- 1. snapshot at the last 04 migration ------------------------------------------------------------------------
out="$(supabase db reset --local --version "$LAST04" 2>&1)" || fail "reset to $LAST04" "supabase db reset --version $LAST04 failed: $out"
[ "$(q "select to_regclass('public.visits') is not null and to_regclass('public.staff_queue') is null
               and to_regclass('public.platform_settings') is null
               and not exists (select 1 from pg_attribute where attrelid = 'public.visits'::regclass and attname = 'end_reason')")" = t ] \
  || fail "at $LAST04 04 exists and no 05 object exists" "public.visits missing or a 05 object present after reset to $LAST04"
pass "at $LAST04 04 exists and no 05 object exists"

declare -A S_FN S_BODY S_CON S_POL
for f in "${FUNCS[@]}"; do S_FN[$f]="$(snap_fn "$f")"; S_BODY[$f]="$(snap_fn_body "$f")"; done
for c in "${CONS[@]}"; do S_CON[$c]="$(snap_con "$c")"; done
for p in "${POLS[@]}"; do S_POL[$p]="$(snap_pol "$p")"; done
S_MV="$(snap_mv)"
S_MV_DEF="$(snap_mv_def)"
S_MV_ACL="$(snap_mv_acl)"
fingerprint > "$tmp/fp04"

# Non-vacuity (a): every 04 snapshot is non-empty.
for f in "${FUNCS[@]}"; do
  case "${S_FN[$f]}" in
    ?*' | '*service_role:*) pass "04 snapshot non-empty: $f (body, attributes, EXECUTE grants)" ;;
    *) fail "04 snapshot non-empty: $f (body, attributes, EXECUTE grants)" "snapshot at $LAST04 = '${S_FN[$f]}'" ;;
  esac
done
for c in "${CONS[@]}"; do
  case "${S_CON[$c]}" in
    'true CHECK '*) pass "04 snapshot non-empty: ${c#*:} (validated check)" ;;
    *) fail "04 snapshot non-empty: ${c#*:} (validated check)" "snapshot at $LAST04 = '${S_CON[$c]}'" ;;
  esac
done
for p in "${POLS[@]}"; do
  case "${S_POL[$p]}" in
    PERMISSIVE' | 'authenticated' | 'SELECT' | '?*) pass "04 snapshot non-empty: policy ${p#*:}" ;;
    *) fail "04 snapshot non-empty: policy ${p#*:}" "snapshot at $LAST04 = '${S_POL[$p]}'" ;;
  esac
done
case "$S_MV" in
  visit_id:*' | '*security_invoker=true*) pass "04 snapshot non-empty: my_visits columns + reloptions (security_invoker=true)" ;;
  *) fail "04 snapshot non-empty: my_visits columns + reloptions (security_invoker=true)" "snapshot at $LAST04 = '$S_MV'" ;;
esac
[ -n "$S_MV_DEF" ] && [ -n "$S_MV_ACL" ] \
  || fail "04 snapshot non-empty: my_visits definition + grants" "def='$S_MV_DEF' acl='$S_MV_ACL' at $LAST04"
pass "04 snapshot non-empty: my_visits definition + grants"
fp_lines="$(wc -l < "$tmp/fp04")"
grep -q '^con public.orders orders_queued_time type=c v=true ' "$tmp/fp04" && [ "$fp_lines" -gt 200 ] \
  || fail "04 catalog fingerprint non-empty (incl. orders_queued_time validated)" "$fp_lines lines at $LAST04"
pass "04 catalog fingerprint non-empty (incl. orders_queued_time validated)"

# --- 2. apply 05 explicitly (the files, oldest first, one transaction each; M4 after a fingerprint of M1–M3) ---------
for v in "${VERSIONS_05_UP[@]}"; do
  [ "$v" != "$M4" ] || continue
  f="$(ls "$root"/supabase/migrations/"$v"_*.sql 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] || fail "05 up applies M1–M4" "no supabase/migrations/${v}_*.sql"
  out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$f" 2>&1)" \
    || fail "05 up applies M1–M4" "psql -f $(basename "$f") failed: $out"
done
fingerprint > "$tmp/fp05m3"
m4_up="$(ls "$root"/supabase/migrations/"$M4"_*.sql 2>/dev/null | head -n1 || true)"
[ -n "$m4_up" ] || fail "05 up applies M1–M4" "no supabase/migrations/${M4}_*.sql"
out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$m4_up" 2>&1)" \
  || fail "05 up applies M1–M4" "psql -f $(basename "$m4_up") failed: $out"
[ "$(q "select to_regclass('public.staff_queue') is not null and to_regclass('public.platform_settings') is not null
               and to_regprocedure('private.close_stale_visits()') is not null
               and to_regprocedure('private.queue_visit_extras(boolean)') is not null")" = t ] \
  || fail "05 up applies M1–M4" "05 objects missing after the 05 up"
pass "05 up applies M1–M4"
fingerprint > "$tmp/fp05"

# 05-M4 (T10 fix #82, #27): M4 changes the catalog; its down restores the M1–M3 catalog exactly; it re-applies exactly.
! cmp -s "$tmp/fp05m3" "$tmp/fp05" \
  || fail "M4 changes the catalog" "fingerprint after M4 equals the fingerprint after M1–M3"
pass "M4 changes the catalog"
m4_down="$(ls "$DOWN_DIR"/"$M4"_*.down.sql 2>/dev/null | head -n1 || true)"
[ -n "$m4_down" ] || fail "M4 down restores the M1–M3 catalog exactly" "no $DOWN_DIR/${M4}_*.down.sql"
out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$m4_down" 2>&1)" \
  || fail "M4 down restores the M1–M3 catalog exactly" "psql -f down/$(basename "$m4_down") failed: $out"
fingerprint > "$tmp/fp05m4down"
cmp -s "$tmp/fp05m3" "$tmp/fp05m4down" \
  || fail "M4 down restores the M1–M3 catalog exactly" \
          "$(diff "$tmp/fp05m3" "$tmp/fp05m4down" | grep '^[<>]' | cut -c1-240 | head -n 12 | tr '\n' ' ')"
pass "M4 down restores the M1–M3 catalog exactly"
out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$m4_up" 2>&1)" \
  || fail "M4 re-applies over its own down" "psql -f $(basename "$m4_up") failed: $out"
fingerprint > "$tmp/fp05m4reup"
cmp -s "$tmp/fp05" "$tmp/fp05m4reup" \
  || fail "M4 re-applies over its own down" \
          "$(diff "$tmp/fp05" "$tmp/fp05m4reup" | grep '^[<>]' | cut -c1-240 | head -n 12 | tr '\n' ' ')"
pass "M4 re-applies over its own down"
out="$(supabase migration repair --local --status applied "${VERSIONS_05_UP[@]}" 2>&1)" \
  || fail "migration repair marks the 05 versions applied" "supabase migration repair --status applied failed: $out"
pass "migration repair marks the 05 versions applied"

# Non-vacuity (b): at the 05-up state each replaced object differs from its 04 snapshot.
for f in "${FUNCS[@]}"; do
  [ "$(snap_fn_body "$f")" != "${S_BODY[$f]}" ] \
    || fail "05 up changes $f (body differs from 04)" "md5(prosrc) after the 05 up equals the 04 snapshot"
  pass "05 up changes $f (body differs from 04)"
done
for c in "${CONS[@]}"; do
  [ "$(snap_con "$c")" != "${S_CON[$c]}" ] \
    || fail "05 up changes ${c#*:} (differs from 04)" "definition after the 05 up equals the 04 snapshot '${S_CON[$c]}'"
  pass "05 up changes ${c#*:} (differs from 04)"
done
for p in "${POLS[@]}"; do
  [ "$(snap_pol "$p")" != "${S_POL[$p]}" ] \
    || fail "05 up changes policy ${p#*:} (differs from 04)" "policy after the 05 up equals the 04 snapshot"
  pass "05 up changes policy ${p#*:} (differs from 04)"
done
[ "$(snap_mv)" != "$S_MV" ] && [ "$(snap_mv_def)" != "$S_MV_DEF" ] \
  || fail "05 up changes my_visits columns + definition (differs from 04)" "my_visits after the 05 up equals the 04 snapshot"
pass "05 up changes my_visits columns + definition (differs from 04)"
! cmp -s "$tmp/fp04" "$tmp/fp05" \
  || fail "05 up changes the catalog fingerprint" "fingerprint after the 05 up equals the 04 fingerprint"
pass "05 up changes the catalog fingerprint"
[ "$(q "select count(*) from cron.job where jobname = 'wp-close-stale-visits'
                                    and command = 'select private.close_stale_visits()'")" = 1 ] \
  || fail "05 up schedules wp-close-stale-visits" "no cron.job row wp-close-stale-visits after the 05 up"
pass "05 up schedules wp-close-stale-visits"

# --- 3. rows through the real 05 functions (as owner); every visit current-day and closed in its own transaction -----
SC=00000000-0000-4000-8000-000000005091
MEM=00000000-0000-4000-8000-000000065091
CEN=00000000-0000-4000-8000-0000000c5091
MSHIP=00000000-0000-4000-8000-00000000d591
OB=00000000-0000-4000-8000-00000000f591
TEA=00000000-0000-4000-8000-00000000a591
TMP=00000000-0000-4000-8000-00000000a592
SHK=00000000-0000-4000-8000-00000000a593
H=0505050505050505050505050505050505050505050505050505050505050505
q "insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$SC',  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-5091@users.wellnesspass.invalid',  '919000005091'),
     ('$MEM', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-65091@users.wellnesspass.invalid', '919000065091');
   insert into public.profiles (id, display_name, phone_e164) values
     ('$SC',  'E2E Down5 Staff',  '+919000005091'),
     ('$MEM', 'E2E Down5 Member', '+919000065091');
   insert into public.centers (id, slug, name) values ('$CEN', 'e2e-down5', 'E2E Down5 Center');
   insert into public.role_assignments (user_id, role, center_id) values ('$SC', 'staff', '$CEN');
   insert into public.center_memberships
     (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
      consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
   values ('$MSHIP', '$MEM', '$CEN', '+919000065091', 'E2E Down5 Member', 'active', now(),
           now(), '$SC', 'center_admin', 'r1-draft', '$SC');
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity)
   values ('$OB', '$MSHIP', '$MEM', '$CEN', 'opening_balance', 10);
   insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role)
   values ('$OB', '$MEM', '$CEN', 'E2E down5 paper register', '$SC', 'center_admin');
   insert into public.menu_items (id, center_id, kind, code, label) values
     ('$TEA', '$CEN', 'tea_flavor', 'lemon', 'Lemon'),
     ('$TMP', '$CEN', 'tea_temperature', 'hot', 'Hot'),
     ('$SHK', '$CEN', 'shake', 'vanilla', 'Vanilla');" \
  || fail "staff, member, membership, opening balance and menu inserted as owner" "could not insert the setup rows"
pass "staff, member, membership, opening balance and menu inserted as owner"

# One DO block = one transaction per visit: check-in, then the visit is ended before commit.
checkin() {   # $1 request id → prints the visit id
  q "select r->>'visitId' from (select public.member_check_in('$MEM', '$1', '$H', 'e2e-down5', '$TEA', false, '$TMP',
                                                               '$SHK', null) r) x where (r->>'ok')::boolean"
}
run_visit() {   # $1 name, $2 PL/pgSQL statements using v (visit id) and r (jsonb)
  q "do \$\$ declare r jsonb; v uuid; t uuid; s uuid; begin
       r := public.member_check_in('$MEM', gen_random_uuid(), '$H', 'e2e-down5', '$TEA', false, '$TMP', '$SHK', null);
       if not coalesce((r->>'ok')::boolean, false) then raise exception 'check-in refused: %', r; end if;
       v := (r->>'visitId')::uuid; t := (r->'tea'->>'orderId')::uuid; s := (r->'shake'->>'orderId')::uuid;
       $2
     end \$\$" >/dev/null 2>"$tmp/err" || fail "$1" "$(cat "$tmp/err")"
}
ok_or_raise() { echo "if not coalesce((r->>'ok')::boolean, false) then raise exception '$1: %', r; end if;"; }

run_visit "visit A: check-in, staff cancel with refund (one transaction)" "
  r := public.queue_cancel_visit('$SC', gen_random_uuid(), '$H', v, 'E2E down5 no-show', true); $(ok_or_raise cancel)"
pass "visit A: check-in, staff cancel with refund (one transaction)"
run_visit "visit B: check-in, day close, staff refund (one transaction)" "
  perform private.day_close_visit(v, 'schedule');
  r := public.queue_refund_visit('$SC', gen_random_uuid(), '$H', v, 'E2E down5 day closed refund'); $(ok_or_raise refund)"
pass "visit B: check-in, day close, staff refund (one transaction)"
run_visit "visit C: check-in, advanced to served (one transaction)" "
  r := public.queue_advance_order('$SC', gen_random_uuid(), '$H', t, 'queued'); $(ok_or_raise advance1)
  r := public.queue_advance_order('$SC', gen_random_uuid(), '$H', t, 'preparing'); $(ok_or_raise advance2)
  r := public.member_complete_tea('$MEM', gen_random_uuid(), '$H', v); $(ok_or_raise tea_done)
  r := public.queue_advance_order('$SC', gen_random_uuid(), '$H', s, 'queued'); $(ok_or_raise advance3)
  r := public.queue_advance_order('$SC', gen_random_uuid(), '$H', s, 'preparing'); $(ok_or_raise advance4)"
pass "visit C: check-in, advanced to served (one transaction)"

got="$(q "select (select string_agg(v.status || '/' || v.end_reason || '/' || (v.ended_at is not null)::text
                                    || '/' || (v.service_day = private.service_day(c.timezone, now()))::text, ',' order by v.token_no)
                    from public.visits v join public.centers c on c.id = v.center_id where v.center_id = '$CEN')
              || ' ' || (select count(*) from public.credit_ledger where center_id = '$CEN' and entry_type = 'refund')
              || ' ' || (select count(*) from public.credit_ledger where center_id = '$CEN' and entry_type = 'debit')
              || ' ' || (select sum(quantity) from public.credit_ledger where membership_id = '$MSHIP')
              || ' ' || (select string_agg(action || ':' || n, ',' order by action collate \"C\")
                           from (select action, count(*) n from public.audit_events where center_id = '$CEN'
                                  group by action) a)
              || ' ' || (select count(*) from public.visits where status = 'active')")"
want="cancelled/staff_cancelled/true/true,cancelled/day_closed/true/true,completed/served/true/true 2 3 9 credit.refunded:1,order.advanced:5,visit.cancelled:1,visit.checked_in:3,visit.day_closed:1 0"
[ "$got" = "$want" ] || fail "05 rows: 2 refunds, 3 debits, balance 9, closed visits and their audit rows, no active visit" \
  "got '$got', want '$want'"
pass "05 rows: 2 refunds, 3 debits, balance 9, closed visits and their audit rows, no active visit"

rows() {
  q "select 'v ' || coalesce(string_agg(concat_ws(':', id, membership_id, center_id, service_day, token_no, status, accepted_at,
                                                 coalesce(ended_at::text, ''), request_id), ',' order by id), '')
            from public.visits"
  q "select 'o ' || coalesce(string_agg(concat_ws(':', id, visit_id, kind, state, item_code, coalesce(queued_at::text, ''),
                                                 state_changed_at, created_at), ',' order by id), '')
            from public.orders"
  q "select 'l ' || coalesce(string_agg(concat_ws(':', id, membership_id, user_id, center_id, entry_type, quantity,
                                                 coalesce(visit_id::text, ''), coalesce(voids_entry_id::text, ''), created_at),
                                        ',' order by id), '')
            from public.credit_ledger"
  q "select 'n ' || coalesce(string_agg(concat_ws(':', entry_id, reason, actor_id, actor_role), ',' order by entry_id), '')
            from public.credit_ledger_notes"
  q "select 'a ' || coalesce(string_agg(concat_ws(':', id, action, object_type, coalesce(object_id::text, ''),
                                                 coalesce(actor_role::text, ''), md5(coalesce(after::text, ''))),
                                        ',' order by id), '')
            from public.audit_events"
}
rows > "$tmp/rows_before"
grep -q '^l .*:refund:1:' "$tmp/rows_before" && grep -q '^a .*:visit.day_closed:' "$tmp/rows_before" \
  || fail "rows recorded before the downs (non-empty)" "refund or audit rows missing from the snapshot"
pass "rows recorded before the downs (non-empty)"

# --- 4. the 05 downs, newest first ---------------------------------------------------------------------------------
for v in "${VERSIONS_05_DOWN[@]}"; do
  f="$(ls "$DOWN_DIR"/"$v"_*.down.sql 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] || fail "apply down for $v" "no $DOWN_DIR/${v}_*.down.sql"
  out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$f" 2>&1)" || fail "apply down/$(basename "$f")" "$out"
  pass "apply down/$(basename "$f")"
done

# --- 5. every 05 object is gone; the job is unscheduled ------------------------------------------------------------
left="$(q "select coalesce(string_agg(c.relname, ',' order by c.relname collate \"C\"), '')
             from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relname in
              ('platform_settings', 'staff_queue', 'staff_unserved_visits', 'visits_center_cancelled',
               'credit_ledger_one_refund_per_visit')")"
[ -z "$left" ] || fail "every 05 object gone: platform_settings, staff_queue, staff_unserved_visits, 2 indexes" "still there: $left"
pass "every 05 object gone: platform_settings, staff_queue, staff_unserved_visits, 2 indexes"

left="$(q "select coalesce(string_agg(s.nspname || '.' || p.proname, ',' order by s.nspname collate \"C\", p.proname collate \"C\"), '')
             from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where (s.nspname = 'private' and p.proname in
                    ('visit_state_check', 'credit_ledger_refund_complete', 'queue_member_name', 'visit_refunded',
                     'platform_settings_guard', 'close_visit', 'day_close_visit', 'close_stale_visits'))
               or (s.nspname = 'public' and p.proname in
                    ('admin_set_platform_settings', 'queue_advance_order', 'member_complete_tea', 'queue_cancel_visit',
                     'queue_refund_visit', 'tv_board'))")"
[ -z "$left" ] || fail "every 05 object gone: 6 public functions, 8 private functions" "still there: $left"
pass "every 05 object gone: 6 public functions, 8 private functions"
[ "$(q "select to_regprocedure('private.queue_visit_extras(boolean)') is null")" = t ] \
  || fail "every 05 object gone: private.queue_visit_extras(boolean) (05-M4)" "private.queue_visit_extras(boolean) still exists"
pass "every 05 object gone: private.queue_visit_extras(boolean) (05-M4)"

left="$(q "select coalesce(string_agg(c.relname || '.' || a.attname, ',' order by c.relname || '.' || a.attname collate \"C\"), '')
             from pg_attribute a join pg_class c on c.oid = a.attrelid
            where not a.attisdropped
              and ((c.oid = 'public.visits'::regclass and a.attname = 'end_reason')
                or (c.oid = 'public.orders'::regclass and a.attname in ('preparing_at', 'served_at', 'completed_at', 'cancelled_at')))")"
[ -z "$left" ] || fail "every 05 object gone: visits.end_reason, 4 order timestamps" "still there: $left"
pass "every 05 object gone: visits.end_reason, 4 order timestamps"

left="$(q "select coalesce(string_agg(conname, ',' order by conname collate \"C\"), '')
             from pg_constraint where conname in
              ('visits_end_reason', 'orders_locked_unqueued', 'orders_preparing_time', 'orders_served_time',
               'orders_completed_time', 'orders_cancelled_time', 'credit_ledger_refund_complete',
               'orders_state_consistent', 'visits_state_consistent')")"
[ -z "$left" ] || fail "every 05 object gone: 6 check constraints, 3 constraint triggers" "still there: $left"
pass "every 05 object gone: 6 check constraints, 3 constraint triggers"

[ "$(q "select to_regtype('public.visit_end_reason') is null")" = t ] \
  || fail "every 05 object gone: type visit_end_reason" "public.visit_end_reason still exists"
pass "every 05 object gone: type visit_end_reason"

got="$(q "select (select count(*) from cron.job where jobname = 'wp-close-stale-visits') || '/'
              || (select count(*) from pg_extension where extname = 'pg_cron')")"
[ "$got" = "0/1" ] || fail "wp-close-stale-visits unscheduled, pg_cron kept" "job count/extension count = $got, want 0/1"
pass "wp-close-stale-visits unscheduled, pg_cron kept"

# --- 6. rows stay; the replaced objects equal their 04 snapshots -----------------------------------------------------
rows > "$tmp/rows_after"
cmp -s "$tmp/rows_before" "$tmp/rows_after" \
  || fail "visits, orders, ledger (refunds incl.), notes and audit rows unchanged by the downs" \
          "rows differ: $(diff "$tmp/rows_before" "$tmp/rows_after" | cut -c1-300 | head -n 6 | tr '\n' ' ')"
pass "visits, orders, ledger (refunds incl.), notes and audit rows unchanged by the downs"

for f in "${FUNCS[@]}"; do
  got="$(snap_fn "$f")"
  [ "$got" = "${S_FN[$f]}" ] \
    || fail "$f restored: body, attributes, EXECUTE grants = 04 snapshot" "after the downs '$got', 04 snapshot '${S_FN[$f]}'"
  pass "$f restored: body, attributes, EXECUTE grants = 04 snapshot"
done
for c in credit_ledger_shape audit_reason_required; do
  k="$(printf '%s\n' "${CONS[@]}" | grep ":$c\$")"
  got="$(snap_con "$k")"
  [ "$got" = "${S_CON[$k]}" ] || fail "$c restored = 04 snapshot" "after the downs '$got', 04 snapshot '${S_CON[$k]}'"
  pass "$c restored = 04 snapshot"
done
k="public.orders:orders_queued_time"
got="$(snap_con "$k")"
want="false ${S_CON[$k]#true } NOT VALID"
[ "$got" = "$want" ] || fail "orders_queued_time present: the 04 check, NOT VALID (spec)" "after the downs '$got', want '$want'"
pass "orders_queued_time present: the 04 check, NOT VALID (spec)"
for p in "${POLS[@]}"; do
  got="$(snap_pol "$p")"
  [ "$got" = "${S_POL[$p]}" ] || fail "policy ${p#*:} restored = 04 snapshot" "after the downs '$got', 04 snapshot '${S_POL[$p]}'"
  pass "policy ${p#*:} restored = 04 snapshot"
done
got="$(snap_mv)"
[ "$got" = "$S_MV" ] || fail "my_visits columns + reloptions (security_invoker) = 04 snapshot" "after the downs '$got', 04 snapshot '$S_MV'"
pass "my_visits columns + reloptions (security_invoker) = 04 snapshot"
got="$(snap_mv_def)"
[ "$got" = "$S_MV_DEF" ] || fail "my_visits definition = 04 snapshot" "after the downs '$got', 04 snapshot '$S_MV_DEF'"
pass "my_visits definition = 04 snapshot"
got="$(snap_mv_acl)"
[ "$got" = "$S_MV_ACL" ] || fail "my_visits grants = 04 snapshot" "after the downs '$got', 04 snapshot '$S_MV_ACL'"
pass "my_visits grants = 04 snapshot"

# The whole catalog equals the 04 fingerprint, except orders_queued_time (validated → NOT VALID, spec).
fingerprint > "$tmp/fp_down"
sed -e '/^con public\.orders orders_queued_time type=c /{s/ v=true / v=false /;s/$/ NOT VALID/;}' "$tmp/fp04" > "$tmp/fp04_expected"
! cmp -s "$tmp/fp04" "$tmp/fp04_expected" \
  || fail "catalog (public + private) = 04 fingerprint except orders_queued_time NOT VALID" "expected-fingerprint edit matched no line"
cmp -s "$tmp/fp04_expected" "$tmp/fp_down" \
  || fail "catalog (public + private) = 04 fingerprint except orders_queued_time NOT VALID" \
          "$(diff "$tmp/fp04_expected" "$tmp/fp_down" | grep '^[<>]' | cut -c1-240 | head -n 12 | tr '\n' ' ')"
pass "catalog (public + private) = 04 fingerprint except orders_queued_time NOT VALID"

# Behaviour = 04: a refund is reserved again; the restored 04 member_check_in accepts a check-in (new visit + debit).
if out="$(q "insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity)
             values ('$MSHIP', '$MEM', '$CEN', 'refund', 1)" 2>&1)"; then
  fail "a new refund is rejected as reserved again (04 rule)" "a refund insert succeeded after the downs"
fi
case "$out" in
  *"credit_ledger: entry type reserved"*) pass "a new refund is rejected as reserved again (04 rule)" ;;
  *) fail "a new refund is rejected as reserved again (04 rule)" "unexpected error: $out" ;;
esac
vid="$(checkin 00000000-0000-4000-8000-00000000e591 2>&1)" \
  || fail "restored 04 member_check_in accepts a check-in (token 4, debit, balance 8)" "check-in failed: $vid"
got="$(q "select v.token_no || '/' || v.status || '/'
              || (select count(*) from public.credit_ledger e where e.visit_id = v.id and e.entry_type = 'debit') || '/'
              || (select sum(quantity) from public.credit_ledger where membership_id = '$MSHIP')
         from public.visits v where v.id = '${vid:-00000000-0000-0000-0000-000000000000}'")"
[ "$got" = "4/active/1/8" ] \
  || fail "restored 04 member_check_in accepts a check-in (token 4, debit, balance 8)" "token/status/debits/balance = '$got' (visit '$vid')"
pass "restored 04 member_check_in accepts a check-in (token 4, debit, balance 8)"

# --- 7. repair, then re-up (back to a clean stack with every migration) --------------------------------------------
out="$(supabase migration repair --local --status reverted "${VERSIONS_05_DOWN[@]}" 2>&1)" \
  || fail "migration repair marks the 05 versions reverted" "$out"
pass "migration repair marks the 05 versions reverted"
# Re-up compared at the last 05 version (#27), so migrations of later features do not change this fingerprint.
supabase db reset --local --version "$LAST05" >/dev/null 2>&1 \
  || fail "final supabase db reset re-applies 05" "supabase db reset --version $LAST05 failed"
[ "$(q "select to_regclass('public.staff_queue') is not null and to_regclass('public.platform_settings') is not null
               and to_regprocedure('public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)') is not null
               and to_regprocedure('private.close_stale_visits()') is not null
               and to_regprocedure('private.queue_visit_extras(boolean)') is not null
               and (select count(*) from cron.job where jobname = 'wp-close-stale-visits') = 1")" = t ] \
  || fail "final supabase db reset re-applies 05 (objects + job back)" "05 objects or the job missing after the final reset"
pass "final supabase db reset re-applies 05 (objects + job back)"
fingerprint > "$tmp/fp_reup"
cmp -s "$tmp/fp05" "$tmp/fp_reup" \
  || fail "catalog after the re-up = 05-up fingerprint" \
          "$(diff "$tmp/fp05" "$tmp/fp_reup" | grep '^[<>]' | cut -c1-240 | head -n 12 | tr '\n' ' ')"
pass "catalog after the re-up = 05-up fingerprint"
supabase db reset --local >/dev/null 2>&1 || fail "final full reset (all migrations)" "supabase db reset failed"
[ "$(q "select to_regclass('public.staff_queue') is not null
               and to_regprocedure('private.queue_visit_extras(boolean)') is not null")" = t ] \
  || fail "final full reset (all migrations)" "public.staff_queue or private.queue_visit_extras(boolean) missing after the full reset"
pass "final full reset (all migrations)"
echo "1..$n"
