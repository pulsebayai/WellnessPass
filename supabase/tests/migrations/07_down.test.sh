#!/usr/bin/env bash
# 07-A step A6 (AC-16 as amended by T-1; 07 spec "Down scripts" and Test strategy §6; plan A6, A-R2; carried C1/C2,
# C-A4-2): the 07-A downs (M3 → M2 → M1) restore the 06 database on a stack that holds 07-A data, the 07 rows stay,
# M1 re-applies as a no-op, and the fix-forward (M2 + M3 re-applied by psql over those rows) validates the 07 shape.
# Sequence (spec §6 steps 1–5):
#   1. guard first: DB_URL must be the local stack (127.0.0.1 / localhost), else FAIL before any psql call;
#      `supabase db reset --version <06-M1>`; snapshot F06: the bodies + attributes + EXECUTE grants of
#      public.queue_refund_visit, private.visit_refunded, private.queue_visit_extras, private.credit_ledger_reserved_types;
#      my_visits and ledger_history (columns, definition, grants); credit_ledger_shape and audit_reason_required;
#      audit_events privileges (table + column ACLs) and policies; the whole-catalog fingerprint of public + private
#      (06_down.test.sh query); non-vacuity: every snapshot non-empty, the enum has no 'adjustment';
#   2. up (A-R2: M1 is never in one transaction with M2): M1 alone (`psql -1 -f`), then M2, then M3 (each its own
#      `psql -1 -f`) + `migration repair --status applied`; non-vacuity: each replaced object differs from F06;
#      07-A data through the real functions (as owner): visit A checked in and served (completed) → a visit-linked +1
#      adjustment; visit B checked in → staff cancel with refund; one plain −2 adjustment; an audit read as the
#      center admin (authenticated, live session, rolled back) sees the center's rows incl. 2 credit.adjusted;
#   3. downs M3 → M2 → M1 (`psql -1 -f` each): every visit / order / ledger / notes / audit row unchanged (2 adjustment
#      rows, 2 notes, 2 credit.adjusted rows); a raw `adjustment` insert as owner → 23514 credit_ledger_shape;
#      credit_ledger_shape NOT VALID (convalidated = false); authenticated reads no audit_events (42501) and
#      console_audit_events is gone; each snapshot = F06; ledger_history has its 13 columns and grants and no dependant
#      was lost; catalog = F06 except: the enum keeps 'adjustment' and credit_ledger_shape is NOT VALID;
#   3b. M1 re-applied alone (`psql -1 -f`) over the type that keeps the value: succeeds, catalog unchanged (no-op);
#   4. fix-forward over data (T-1): M2 then M3 re-applied (each its own `psql -1 -f`) on the downed stack that holds the
#      adjustment rows → succeed; credit_ledger_shape validated (convalidated = true); the rows unchanged and every
#      adjustment row passes the 07 shape; catalog = F07 (the 07-up fingerprint); a new adjustment is accepted; the
#      center admin reads console_audit_events again;
#   5. `migration repair --status reverted` + `supabase db reset --version <07-M3>` (clean re-up): catalog = F07;
#      final plain `supabase db reset` with an object check.
# Local ephemeral stack only (CI db job, after 06_down.test.sh; each reset re-creates the 05 M3 cron job, so the next CI
# step switches it off again). Writes data: refuses any non-local DB before any psql call. Test data: center admin
# +91 90000 07091, member +91 90000 67091 (D-38 pool); the stack is reset after. TAP output with a fixed plan; any
# missing line fails the run.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

PLAN=49
V06=20261211000002
V07_1=20261212000001
V07_2=20261212000002
V07_3=20261212000003
M1_UP="$root/supabase/migrations/${V07_1}_ledger_adjustment_type.sql"
M2_UP="$root/supabase/migrations/${V07_2}_credit_adjustment.sql"
M3_UP="$root/supabase/migrations/${V07_3}_audit_read.sql"
DOWN_DIR="$root/supabase/migrations/down"
M1_DOWN="$DOWN_DIR/${V07_1}_ledger_adjustment_type.down.sql"
M2_DOWN="$DOWN_DIR/${V07_2}_credit_adjustment.down.sql"
M3_DOWN="$DOWN_DIR/${V07_3}_audit_read.down.sql"

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
# Host-anchored (verifier note, A6): the authority's host must be 127.0.0.1 or localhost, so a URL that merely
# contains "@127.0.0.1:" later (query string, password, path) is refused.
if ! [[ "$DB_URL" =~ ^postgres(ql)?://[^@/?#]*@(127\.0\.0\.1|localhost):[0-9]+(/|$) ]]; then
  echo "FAIL: 07_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1
fi

echo "1..$PLAN"
tmp="$(mktemp -d)"
n=0
pass() { n=$((n + 1)); echo "ok $n - $1"; }
fail() { n=$((n + 1)); echo "not ok $n - $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
apply() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$1" 2>&1; }   # one file, one transaction

cleanup() {
  status=$?
  rm -rf "$tmp"
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

command -v psql >/dev/null || fail "psql and supabase CLI available; 07-A up and down files present" "psql is required on the runner"
command -v supabase >/dev/null || fail "psql and supabase CLI available; 07-A up and down files present" "supabase CLI is required on the runner"
for f in "$M1_UP" "$M2_UP" "$M3_UP" "$M1_DOWN" "$M2_DOWN" "$M3_DOWN"; do
  [ -f "$f" ] || fail "psql and supabase CLI available; 07-A up and down files present" "missing ${f#"$root"/}"
done
pass "psql and supabase CLI available; 07-A up and down files present"

FUNCS=("public.queue_refund_visit(uuid, uuid, text, uuid, text)" "private.visit_refunded(uuid)"
       "private.queue_visit_extras(boolean)" "private.credit_ledger_reserved_types()")
CONS=("public.credit_ledger:credit_ledger_shape" "public.audit_events:audit_reason_required")
VIEWS=("public.my_visits" "public.ledger_history")
ADJ="public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)"

# --- snapshot helpers (05/06_down.test.sh formats) -----------------------------------------------------------------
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
# constraint: validated + definition (pg_get_constraintdef appends NOT VALID for an unvalidated check)
snap_con() {
  q "select coalesce((select c.convalidated::text || ' ' || pg_get_constraintdef(c.oid) from pg_constraint c
                       where c.conrelid = to_regclass('${1%%:*}') and c.conname = '${1#*:}'), '')"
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
# audit_events: table ACL | column ACLs | policies
snap_audit() {
  q "select coalesce((select array_to_string(relacl, ',') from pg_class where oid = 'public.audit_events'::regclass), '')
            || ' | ' || coalesce((select string_agg(attname || '=' || array_to_string(attacl, ','), ';' order by attname collate \"C\")
                                    from pg_attribute where attrelid = 'public.audit_events'::regclass and attnum > 0
                                     and not attisdropped and attacl is not null), '')
            || ' | ' || coalesce((select string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, ',') || ':'
                                                    || coalesce(qual, ''), ';' order by policyname collate \"C\")
                                    from pg_policies where schemaname = 'public' and tablename = 'audit_events'), '')"
}
enum_labels() { q "select string_agg(enumlabel, ',' order by enumsortorder) from pg_enum where enumtypid = 'public.ledger_entry_type'::regtype"; }
shape_valid() { q "select convalidated from pg_constraint where conrelid = 'public.credit_ledger'::regclass and conname = 'credit_ledger_shape'"; }
# Dependants (views / rules of other relations) of public.ledger_history, by name.
lh_dependants() {
  q "select coalesce(string_agg(distinct dc.relname::text, ',' order by dc.relname::text), '')
       from pg_depend d join pg_rewrite r on r.oid = d.objid join pg_class dc on dc.oid = r.ev_class
      where d.classid = 'pg_rewrite'::regclass and d.refobjid = to_regclass('public.ledger_history')
        and dc.oid <> d.refobjid"
}

# Whole-catalog fingerprint of public + private (identical to 05/06_down.test.sh), one line per object property, sorted
# (C collation). Grantors are left out; extension members are excluded.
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

# --- 1. the 06 state (F06) ------------------------------------------------------------------------------------------
out="$(supabase db reset --local --version "$V06" 2>&1)" || fail "reset to $V06 (06-M1); no 07 object, enum without 'adjustment'" "supabase db reset --version $V06 failed: $out"
[ "$(q "select to_regclass('public.console_audit_events') is null
               and to_regprocedure('$ADJ') is null
               and to_regclass('public.credit_ledger_one_credit_back_per_visit') is null
               and not exists (select 1 from pg_enum where enumtypid = 'public.ledger_entry_type'::regtype
                                                    and enumlabel = 'adjustment')")" = t ] \
  || fail "reset to $V06 (06-M1); no 07 object, enum without 'adjustment'" "a 07 object exists after reset to $V06"
pass "reset to $V06 (06-M1); no 07 object, enum without 'adjustment'"

declare -A S_FN S_CON S_VIEW
for f in "${FUNCS[@]}"; do S_FN[$f]="$(snap_fn "$f")"; done
for c in "${CONS[@]}"; do S_CON[$c]="$(snap_con "$c")"; done
for v in "${VIEWS[@]}"; do S_VIEW[$v]="$(snap_view "$v")"; done
S_AUDIT="$(snap_audit)"
S_ENUM="$(enum_labels)"
S_LHDEP="$(lh_dependants)"
fingerprint > "$tmp/f06"

ok_snap=1; why=''
# Expected EXECUTE per function, as granted by the migrations (05 queue_states l.259/328–329, 05 queue_functions,
# 05-M4 staff_queue_extras l.27–28): the trigger function has no EXECUTE for any client role or service_role.
declare -A W_EXEC=(
  ["public.queue_refund_visit(uuid, uuid, text, uuid, text)"]='anon:false,authenticated:false,public:false,service_role:true'
  ["private.visit_refunded(uuid)"]='anon:false,authenticated:true,public:false,service_role:true'
  ["private.queue_visit_extras(boolean)"]='anon:false,authenticated:true,public:false,service_role:true'
  ["private.credit_ledger_reserved_types()"]='anon:false,authenticated:false,public:false,service_role:false'
)
for f in "${FUNCS[@]}"; do case "${S_FN[$f]}" in ?*' | '*" | ${W_EXEC[$f]}") ;; *) ok_snap=0; why="$why $f='${S_FN[$f]}'" ;; esac; done
for c in "${CONS[@]}"; do case "${S_CON[$c]}" in 'true CHECK '*) ;; *) ok_snap=0; why="$why ${c#*:}='${S_CON[$c]}'" ;; esac; done
for v in "${VIEWS[@]}"; do case "${S_VIEW[$v]}" in ?*' | '*security_invoker=true*' | '?*' | '*authenticated:SELECT*) ;; *) ok_snap=0; why="$why $v" ;; esac; done
case "$S_AUDIT" in ?*' | '*' | '*) ;; *) ok_snap=0; why="$why audit_events='$S_AUDIT'" ;; esac
[ "$ok_snap" = 1 ] || fail "F06 snapshots non-empty: 4 functions, 2 validated checks, my_visits + ledger_history (security_invoker, grants), audit_events" "$why"
pass "F06 snapshots non-empty: 4 functions, 2 validated checks, my_visits + ledger_history (security_invoker, grants), audit_events"
[ "$(q "select count(*) from pg_attribute where attrelid = 'public.ledger_history'::regclass and attnum > 0 and not attisdropped")" = 13 ] \
  || fail "F06 ledger_history has 13 columns" "columns: $(cut -d'|' -f1 <<<"${S_VIEW[public.ledger_history]}")"
pass "F06 ledger_history has 13 columns"
fp_lines="$(wc -l < "$tmp/f06")"
grep -q '^con public\.credit_ledger credit_ledger_shape type=c v=true ' "$tmp/f06" \
  && grep -Eq '^type public\.ledger_entry_type e [a-z_,]+$' "$tmp/f06" && ! grep -q 'adjustment' "$tmp/f06" \
  && [ "$fp_lines" -gt 200 ] \
  || fail "F06 catalog fingerprint non-empty (shape validated, enum line present, no 'adjustment')" "$fp_lines lines at $V06"
pass "F06 catalog fingerprint non-empty (shape validated, enum line present, no 'adjustment')"

# --- 2. up: M1 alone, then M2, then M3 (A-R2: never M1 and M2 in one transaction) -------------------------------------
out="$(apply "$M1_UP")" || fail "07-M1 applies alone (psql -1 -f, its own transaction)" "$out"
[ "$(enum_labels)" = "$S_ENUM,adjustment" ] \
  || fail "07-M1 applies alone (psql -1 -f, its own transaction)" "enum after M1 = '$(enum_labels)'"
pass "07-M1 applies alone (psql -1 -f, its own transaction)"
out="$(apply "$M2_UP")" || fail "07-M2 applies after M1 committed (psql -1 -f)" "$out"
pass "07-M2 applies after M1 committed (psql -1 -f)"
out="$(apply "$M3_UP")" || fail "07-M3 applies (psql -1 -f)" "$out"
pass "07-M3 applies (psql -1 -f)"
out="$(supabase migration repair --local --status applied "$V07_1" "$V07_2" "$V07_3" 2>&1)" \
  || fail "migration repair marks $V07_1 $V07_2 $V07_3 applied" "$out"
pass "migration repair marks $V07_1 $V07_2 $V07_3 applied"

# Non-vacuity: at the 07-up state each replaced object differs from its F06 snapshot.
same=''
for f in "${FUNCS[@]}"; do [ "$(snap_fn "$f")" != "${S_FN[$f]}" ] || same="$same $f"; done
for c in "${CONS[@]}"; do [ "$(snap_con "$c")" != "${S_CON[$c]}" ] || same="$same ${c#*:}"; done
for v in "${VIEWS[@]}"; do [ "$(snap_view "$v")" != "${S_VIEW[$v]}" ] || same="$same $v"; done
[ "$(snap_audit)" != "$S_AUDIT" ] || same="$same audit_events"
[ -z "$same" ] || fail "07 up changes every snapshot object (4 functions, 2 checks, 2 views, audit_events)" "unchanged:$same"
pass "07 up changes every snapshot object (4 functions, 2 checks, 2 views, audit_events)"
[ "$(q "select to_regclass('public.console_audit_events') is not null and to_regprocedure('$ADJ') is not null
               and to_regprocedure('private.credit_ledger_adjustment_complete()') is not null
               and to_regclass('public.credit_ledger_one_credit_back_per_visit') is not null
               and to_regclass('public.audit_events_center_keyset') is not null
               and to_regclass('public.audit_events_center_category') is not null
               and to_regclass('public.audit_events_center_time') is null")" = t ] \
  || fail "07 objects present: console_audit_events, admin_adjust_credits, adjustment trigger fn, 3 indexes; 02 index dropped" "a 07 object is missing"
pass "07 objects present: console_audit_events, admin_adjust_credits, adjustment trigger fn, 3 indexes; 02 index dropped"
[ "$(lh_dependants)" = "$S_LHDEP" ] \
  || fail "ledger_history dependants at the 07-up state = F06 ('$S_LHDEP')" "got '$(lh_dependants)'"
pass "ledger_history dependants at the 07-up state = F06 ('$S_LHDEP')"
fingerprint > "$tmp/f07"
! cmp -s "$tmp/f06" "$tmp/f07" || fail "F07 differs from F06" "fingerprint after the 07 up equals F06"
pass "F07 differs from F06"

# --- 2b. 07-A data through the real functions (as owner) ---------------------------------------------------------------
CA=00000000-0000-4000-8000-000000007091
MEM=00000000-0000-4000-8000-000000067091
CEN=00000000-0000-4000-8000-0000000c7091
MSHIP=00000000-0000-4000-8000-00000000d791
OB=00000000-0000-4000-8000-00000000f791
TEA=00000000-0000-4000-8000-00000000a791
TMP=00000000-0000-4000-8000-00000000a792
SHK=00000000-0000-4000-8000-00000000a793
SID=00000000-0000-4000-8000-00000000b791
H=0707070707070707070707070707070707070707070707070707070707070707
q "insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$CA',  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-7091@users.wellnesspass.invalid',  '919000007091'),
     ('$MEM', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-67091@users.wellnesspass.invalid', '919000067091');
   insert into auth.sessions (id, user_id) values ('$SID', '$CA');
   insert into public.profiles (id, display_name, phone_e164) values
     ('$CA',  'E2E Down7 Admin',  '+919000007091'),
     ('$MEM', 'E2E Down7 Member', '+919000067091');
   insert into public.centers (id, slug, name) values ('$CEN', 'e2e-down7', 'E2E Down7 Center');
   insert into public.role_assignments (user_id, role, center_id) values ('$CA', 'center_admin', '$CEN');
   insert into public.center_memberships
     (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
      consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
   values ('$MSHIP', '$MEM', '$CEN', '+919000067091', 'E2E Down7 Member', 'active', now(),
           now(), '$CA', 'center_admin', 'r1-draft', '$CA');
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity)
   values ('$OB', '$MSHIP', '$MEM', '$CEN', 'opening_balance', 10);
   insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role)
   values ('$OB', '$MEM', '$CEN', 'E2E down7 paper register', '$CA', 'center_admin');
   insert into public.menu_items (id, center_id, kind, code, label) values
     ('$TEA', '$CEN', 'tea_flavor', 'lemon', 'Lemon'),
     ('$TMP', '$CEN', 'tea_temperature', 'hot', 'Hot'),
     ('$SHK', '$CEN', 'shake', 'vanilla', 'Vanilla');" >/dev/null 2>"$tmp/err" \
  || fail "center admin, member, membership (opening balance 10), menu and a live CA session inserted as owner" "$(cat "$tmp/err")"
pass "center admin, member, membership (opening balance 10), menu and a live CA session inserted as owner"

# One DO block = one transaction per visit: check-in, then the visit is ended before commit (no active visit is left
# for the re-created cron job).
run_visit() {   # $1 name, $2 PL/pgSQL statements using v (visit id), t, s (order ids) and r (jsonb)
  q "do \$\$ declare r jsonb; v uuid; t uuid; s uuid; begin
       r := public.member_check_in('$MEM', gen_random_uuid(), '$H', 'e2e-down7', '$TEA', false, '$TMP', '$SHK', null);
       if not coalesce((r->>'ok')::boolean, false) then raise exception 'check-in refused: %', r; end if;
       v := (r->>'visitId')::uuid; t := (r->'tea'->>'orderId')::uuid; s := (r->'shake'->>'orderId')::uuid;
       $2
     end \$\$" >/dev/null 2>"$tmp/err" || fail "$1" "$(cat "$tmp/err")"
}
ok_or_raise() { echo "if not coalesce((r->>'ok')::boolean, false) then raise exception '$1: %', r; end if;"; }
adjust() {   # $1 quantity, $2 reason, $3 visit id or null → prints the jsonb response
  q "select public.admin_adjust_credits('$CA', gen_random_uuid(), '$H', '$CEN', '$MSHIP', $1, '$2', $3)::text"
}

run_visit "visit A: check-in, advanced to served (completed); visit B: check-in, staff cancel with refund" "
  r := public.queue_advance_order('$CA', gen_random_uuid(), '$H', t, 'queued'); $(ok_or_raise advance1)
  r := public.queue_advance_order('$CA', gen_random_uuid(), '$H', t, 'preparing'); $(ok_or_raise advance2)
  r := public.member_complete_tea('$MEM', gen_random_uuid(), '$H', v); $(ok_or_raise tea_done)
  r := public.queue_advance_order('$CA', gen_random_uuid(), '$H', s, 'queued'); $(ok_or_raise advance3)
  r := public.queue_advance_order('$CA', gen_random_uuid(), '$H', s, 'preparing'); $(ok_or_raise advance4)"
run_visit "visit A: check-in, advanced to served (completed); visit B: check-in, staff cancel with refund" "
  r := public.queue_cancel_visit('$CA', gen_random_uuid(), '$H', v, 'E2E down7 no-show', true); $(ok_or_raise cancel)"
pass "visit A: check-in, advanced to served (completed); visit B: check-in, staff cancel with refund"

VA="$(q "select id from public.visits where center_id = '$CEN' and status = 'completed'")"
r1="$(adjust 1 'E2E down7 served shake credit-back' "'$VA'")"
r2="$(adjust -2 'E2E down7 paper register correction' null)"
case "$r1|$r2" in
  *'"ok": true'*'|'*'"ok": true'*) pass "admin_adjust_credits: visit-linked +1 on the completed visit A and plain -2 both ok" ;;
  *) fail "admin_adjust_credits: visit-linked +1 on the completed visit A and plain -2 both ok" "responses '$r1' '$r2'" ;;
esac

got="$(q "select (select string_agg(v.status || '/' || v.end_reason, ',' order by v.token_no) from public.visits v where v.center_id = '$CEN')
              || ' ' || (select string_agg(entry_type || ':' || n, ',' order by entry_type::text collate \"C\")
                           from (select entry_type, count(*) n from public.credit_ledger where center_id = '$CEN' group by entry_type) e)
              || ' ' || (select sum(quantity) from public.credit_ledger where membership_id = '$MSHIP')
              || ' ' || (select count(*) from public.credit_ledger_notes n join public.credit_ledger e on e.id = n.entry_id
                          where e.entry_type = 'adjustment' and e.center_id = '$CEN')
              || ' ' || (select count(*) from public.audit_events where center_id = '$CEN' and action = 'credit.adjusted')
              || ' ' || (select count(*) from public.credit_ledger where visit_id = '${VA:-00000000-0000-0000-0000-000000000000}'
                                                                    and entry_type = 'adjustment' and quantity = 1)")"
want="completed/served,cancelled/staff_cancelled adjustment:2,debit:2,opening_balance:1,refund:1 8 2 2 1"
[ "$got" = "$want" ] \
  || fail "07 rows: 2 adjustments (1 visit-linked), 2 adjustment notes, 2 credit.adjusted rows, 1 refund, balance 8" "got '$got', want '$want'"
pass "07 rows: 2 adjustments (1 visit-linked), 2 adjustment notes, 2 credit.adjusted rows, 1 refund, balance 8"

# Runs $1 as the center admin (authenticated, live session claims) inside one rolled-back transaction; prints the
# result or the error with its SQLSTATE ("ERROR:  <sqlstate>: …"). Never fails the script by itself.
as_ca() {
  printf '%s\n' '\set VERBOSITY verbose' 'begin;' 'set local role authenticated;' \
    "set local request.jwt.claims = '{\"sub\":\"$CA\",\"role\":\"authenticated\",\"session_id\":\"$SID\"}';" "$1" 'rollback;' \
    | psql "$DB_URL" -X -q -At -v ON_ERROR_STOP=1 2>&1 || true
}
got="$(as_ca "select count(*) || '/' || count(*) filter (where action = 'credit.adjusted') from public.console_audit_events where center_id = '$CEN';")"
case "$got" in
  [1-9]*/2) pass "audit read as the center admin (rolled back): console_audit_events rows of the center incl. 2 credit.adjusted" ;;
  *) fail "audit read as the center admin (rolled back): console_audit_events rows of the center incl. 2 credit.adjusted" "got '$got'" ;;
esac

rows() {
  q "select 'v ' || coalesce(string_agg(concat_ws(':', id, membership_id, center_id, service_day, token_no, status,
                                                 coalesce(end_reason::text, ''), accepted_at, coalesce(ended_at::text, ''),
                                                 request_id), ',' order by id), '')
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
                                                 coalesce(actor_role::text, ''), coalesce(reason, ''),
                                                 md5(coalesce(before::text, '')), md5(coalesce(after::text, ''))),
                                        ',' order by id), '')
            from public.audit_events"
}
rows > "$tmp/rows_before"
grep -q '^l .*:adjustment:-2:' "$tmp/rows_before" && grep -q '^l .*:adjustment:1:' "$tmp/rows_before" \
  && grep -q '^a .*:credit\.adjusted:' "$tmp/rows_before" \
  || fail "rows recorded before the downs (adjustments and credit.adjusted present)" "adjustment or audit rows missing from the snapshot"
pass "rows recorded before the downs (adjustments and credit.adjusted present)"

# --- 3. downs M3 → M2 → M1 -------------------------------------------------------------------------------------------
for f in "$M3_DOWN" "$M2_DOWN" "$M1_DOWN"; do
  out="$(apply "$f")" || fail "apply down/$(basename "$f") (psql -1 -f)" "$out"
  pass "apply down/$(basename "$f") (psql -1 -f)"
done

rows > "$tmp/rows_after_down"
cmp -s "$tmp/rows_before" "$tmp/rows_after_down" \
  || fail "after the downs visits, orders, ledger (2 adjustments), notes and audit rows (2 credit.adjusted) unchanged" \
          "rows differ: $(diff "$tmp/rows_before" "$tmp/rows_after_down" | cut -c1-300 | head -n 6 | tr '\n' ' ')"
pass "after the downs visits, orders, ledger (2 adjustments), notes and audit rows (2 credit.adjusted) unchanged"

out="$(printf '%s\n' '\set VERBOSITY verbose' 'begin;' \
        "insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity) values ('$MSHIP', '$MEM', '$CEN', 'adjustment', 1);" \
        'rollback;' | psql "$DB_URL" -X -q -At -v ON_ERROR_STOP=1 2>&1 || true)"
case "$out" in
  *"ERROR:  23514:"*credit_ledger_shape*) pass "after the downs a raw adjustment insert as owner fails 23514 on credit_ledger_shape (05 shape fails closed)" ;;
  *) fail "after the downs a raw adjustment insert as owner fails 23514 on credit_ledger_shape (05 shape fails closed)" "got '$out'" ;;
esac
[ "$(shape_valid)" = f ] || fail "after the downs credit_ledger_shape is NOT VALID (convalidated = false)" "convalidated = '$(shape_valid)'"
pass "after the downs credit_ledger_shape is NOT VALID (convalidated = false)"

got="$(as_ca 'select count(*) from public.audit_events;')"
case "$got" in
  *"ERROR:  42501:"*) pass "after the downs authenticated (center admin, live session) reads no audit_events: 42501" ;;
  *) fail "after the downs authenticated (center admin, live session) reads no audit_events: 42501" "got '$got'" ;;
esac
[ "$(q "select to_regclass('public.console_audit_events') is null")" = t ] \
  || fail "after the downs console_audit_events is gone" "public.console_audit_events still exists"
pass "after the downs console_audit_events is gone"

for f in "${FUNCS[@]}"; do
  got="$(snap_fn "$f")"
  [ "$got" = "${S_FN[$f]}" ] || fail "after the downs the 4 functions = F06 (body, attributes, EXECUTE)" "$f: '$got', F06 '${S_FN[$f]}'"
done
pass "after the downs the 4 functions = F06 (body, attributes, EXECUTE)"
k="public.audit_events:audit_reason_required"
[ "$(snap_con "$k")" = "${S_CON[$k]}" ] || fail "after the downs audit_reason_required = F06" "'$(snap_con "$k")', F06 '${S_CON[$k]}'"
pass "after the downs audit_reason_required = F06"
k="public.credit_ledger:credit_ledger_shape"
want="false ${S_CON[$k]#true } NOT VALID"
[ "$(snap_con "$k")" = "$want" ] || fail "after the downs credit_ledger_shape = the F06 check, NOT VALID" "'$(snap_con "$k")', want '$want'"
pass "after the downs credit_ledger_shape = the F06 check, NOT VALID"
for v in "${VIEWS[@]}"; do
  [ "$(snap_view "$v")" = "${S_VIEW[$v]}" ] || fail "after the downs my_visits and ledger_history = F06 (13 columns, definition, grants)" "$v: '$(snap_view "$v")'"
done
pass "after the downs my_visits and ledger_history = F06 (13 columns, definition, grants)"
[ "$(lh_dependants)" = "$S_LHDEP" ] || fail "after the downs no ledger_history dependant was lost (= F06)" "got '$(lh_dependants)', F06 '$S_LHDEP'"
pass "after the downs no ledger_history dependant was lost (= F06)"
[ "$(snap_audit)" = "$S_AUDIT" ] || fail "after the downs audit_events privileges and policies = F06" "'$(snap_audit)', F06 '$S_AUDIT'"
pass "after the downs audit_events privileges and policies = F06"
[ "$(q "select to_regprocedure('$ADJ') is null and to_regprocedure('private.credit_ledger_adjustment_complete()') is null
               and to_regclass('public.credit_ledger_one_credit_back_per_visit') is null
               and to_regclass('public.audit_events_center_keyset') is null
               and to_regclass('public.audit_events_center_category') is null
               and to_regclass('public.audit_events_center_time') is not null")" = t ] \
  || fail "after the downs every 07 object is gone and the 02 index audit_events_center_time is back" "a 07 object remains or the 02 index is missing"
pass "after the downs every 07 object is gone and the 02 index audit_events_center_time is back"
[ "$(enum_labels)" = "$S_ENUM,adjustment" ] || fail "after the downs the enum keeps 'adjustment' (M1 down is a no-op)" "enum = '$(enum_labels)'"
pass "after the downs the enum keeps 'adjustment' (M1 down is a no-op)"

fingerprint > "$tmp/f_down"
# The shape's definition spans several output lines (pg_get_constraintdef keeps the CASE line breaks): v=true → v=false
# on its first line, and " NOT VALID" after its closing "END, false))", the first line from there that ends with it.
awk '
  /^con public\.credit_ledger credit_ledger_shape type=c / { sub(/ v=true /, " v=false "); inshape = 1 }
  inshape && /END, false\)\)$/ { $0 = $0 " NOT VALID"; inshape = 0 }
  /^type public\.ledger_entry_type e / { $0 = $0 ",adjustment" }
  { print }
' "$tmp/f06" > "$tmp/f06_expected"
[ "$(diff "$tmp/f06" "$tmp/f06_expected" | grep -c '^>')" = 3 ] \
  || fail "after the downs catalog = F06 except: enum keeps 'adjustment', credit_ledger_shape NOT VALID" "expected-fingerprint edits did not match exactly 3 lines (shape first + last line, enum)"
cmp -s "$tmp/f06_expected" "$tmp/f_down" \
  || fail "after the downs catalog = F06 except: enum keeps 'adjustment', credit_ledger_shape NOT VALID" "$(fp_diff "$tmp/f06_expected" "$tmp/f_down")"
pass "after the downs catalog = F06 except: enum keeps 'adjustment', credit_ledger_shape NOT VALID"

# --- 3b. M1 re-up alone over the type that keeps the value: a no-op --------------------------------------------------
out="$(apply "$M1_UP")" || fail "07-M1 re-applies alone over the downed stack (add value if not exists)" "$out"
pass "07-M1 re-applies alone over the downed stack (add value if not exists)"
fingerprint > "$tmp/f_m1reup"
cmp -s "$tmp/f_down" "$tmp/f_m1reup" && [ "$(enum_labels)" = "$S_ENUM,adjustment" ] \
  || fail "07-M1 re-up is a no-op (catalog unchanged, 'adjustment' once)" "$(fp_diff "$tmp/f_down" "$tmp/f_m1reup") enum='$(enum_labels)'"
pass "07-M1 re-up is a no-op (catalog unchanged, 'adjustment' once)"

# --- 4. fix-forward over data (T-1): M2, then M3, each its own transaction ---------------------------------------------
out="$(apply "$M2_UP")" || fail "fix-forward: 07-M2 re-applies over the adjustment rows (psql -1 -f)" "$out"
pass "fix-forward: 07-M2 re-applies over the adjustment rows (psql -1 -f)"
out="$(apply "$M3_UP")" || fail "fix-forward: 07-M3 re-applies (psql -1 -f)" "$out"
pass "fix-forward: 07-M3 re-applies (psql -1 -f)"
[ "$(shape_valid)" = t ] || fail "fix-forward: credit_ledger_shape validated (convalidated = true)" "convalidated = '$(shape_valid)'"
pass "fix-forward: credit_ledger_shape validated (convalidated = true)"
rows > "$tmp/rows_after_ff"
cmp -s "$tmp/rows_before" "$tmp/rows_after_ff" \
  || fail "fix-forward: every row unchanged (the 2 adjustments stay)" "$(diff "$tmp/rows_before" "$tmp/rows_after_ff" | cut -c1-300 | head -n 6 | tr '\n' ' ')"
[ "$(q "select count(*) filter (where not (quantity between -100 and 100 and subscription_id is null and voids_entry_id is null
                                            and order_ref is null and (visit_id is null or quantity = 1)))
               || '/' || count(*) from public.credit_ledger where entry_type = 'adjustment'")" = "0/2" ] \
  || fail "fix-forward: every row unchanged (the 2 adjustments stay)" "an adjustment row fails the 07 shape or the count is not 2"
pass "fix-forward: every row unchanged (the 2 adjustments stay)"
fingerprint > "$tmp/f_ff"
cmp -s "$tmp/f07" "$tmp/f_ff" || fail "fix-forward: catalog = F07 (the 07-up fingerprint)" "$(fp_diff "$tmp/f07" "$tmp/f_ff")"
pass "fix-forward: catalog = F07 (the 07-up fingerprint)"
r3="$(adjust 1 'E2E down7 after fix-forward' null)"
case "$r3" in
  *'"ok": true'*) ;;
  *) fail "fix-forward: a new adjustment is accepted again (balance 9, 3 adjustments, 3 credit.adjusted)" "response '$r3'" ;;
esac
got="$(q "select (select sum(quantity) from public.credit_ledger where membership_id = '$MSHIP') || '/'
              || (select count(*) from public.credit_ledger where center_id = '$CEN' and entry_type = 'adjustment') || '/'
              || (select count(*) from public.audit_events where center_id = '$CEN' and action = 'credit.adjusted')")"
[ "$got" = "9/3/3" ] || fail "fix-forward: a new adjustment is accepted again (balance 9, 3 adjustments, 3 credit.adjusted)" "got '$got'"
pass "fix-forward: a new adjustment is accepted again (balance 9, 3 adjustments, 3 credit.adjusted)"
got="$(as_ca "select count(*) filter (where action = 'credit.adjusted') from public.console_audit_events where center_id = '$CEN';")"
[ "$got" = 3 ] || fail "fix-forward: the center admin reads console_audit_events again (3 credit.adjusted)" "got '$got'"
pass "fix-forward: the center admin reads console_audit_events again (3 credit.adjusted)"

# --- 5. clean re-up at the 07-M3 version, then a full reset ----------------------------------------------------------
out="$(supabase migration repair --local --status reverted "$V07_3" "$V07_2" "$V07_1" 2>&1)" \
  || fail "migration repair marks the 07 versions reverted" "$out"
pass "migration repair marks the 07 versions reverted"
out="$(supabase db reset --local --version "$V07_3" 2>&1)" || fail "supabase db reset --version $V07_3 re-applies 07-A" "$out"
pass "supabase db reset --version $V07_3 re-applies 07-A"
fingerprint > "$tmp/f_reup"
cmp -s "$tmp/f07" "$tmp/f_reup" || fail "after the clean re-up the catalog = F07" "$(fp_diff "$tmp/f07" "$tmp/f_reup")"
pass "after the clean re-up the catalog = F07"
supabase db reset --local >/dev/null 2>&1 || fail "final full reset (all migrations): 07 objects present, shape validated" "supabase db reset failed"
[ "$(q "select to_regclass('public.console_audit_events') is not null and to_regprocedure('$ADJ') is not null")" = t ] \
  && [ "$(shape_valid)" = t ] \
  || fail "final full reset (all migrations): 07 objects present, shape validated" "07 objects missing or shape not validated"
pass "final full reset (all migrations): 07 objects present, shape validated"

[ "$n" = "$PLAN" ] || { echo "not ok $((n + 1)) - TAP plan: ran $n tests, planned $PLAN"; echo "FAIL: plan mismatch"; exit 1; }
