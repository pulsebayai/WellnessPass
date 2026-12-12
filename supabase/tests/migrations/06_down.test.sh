#!/usr/bin/env bash
# 06 step 3, M1b (AC-18; 06 spec "Data model changes -> Down test", owner decision 4): the 06-M1 down
# (supabase/migrations/down/20261211000002_tv_anon_read.down.sql) restores the exact 05 state, and the up re-applies.
# Sequence (spec steps 1-6):
#   1. guard first: DB_URL must be the local stack (127.0.0.1 / localhost), else FAIL before any psql call;
#   2. `supabase db reset --version <last 05>`; snapshot public.tv_board(text) (05 snap_fn format: md5 of prosrc,
#      definer, proconfig, volatility, result, language, EXECUTE for public/anon/authenticated/service_role) and the
#      whole-catalog fingerprint F05 of public + private (05_down.test.sh query, extension members excluded);
#      non-vacuity: both non-empty, tv_settings() absent, anon has no EXECUTE on tv_board;
#   3. up: the M1 file via psql (one transaction) + `migration repair --status applied`; tv_board = 05 snapshot except
#      the anon EXECUTE flag (now true); tv_settings() exists (sql, STABLE, SECURITY DEFINER, search_path="", integer,
#      no arguments, EXECUTE for exactly anon + service_role); anon `select public.tv_settings()` = 2000 (rolled back);
#      fingerprint F06 differs from F05 (non-vacuity: the up was applied before the down);
#   4. down: the M1 down via psql (one transaction); tv_settings() gone (catalog; anon call 42883); tv_board = 05
#      snapshot exactly (service_role still executes it); fingerprint = F05 (nothing else changed); anon
#      `select count(*) from public.tv_board('zz-down-06')` fails with 42501 (rolled back);
#   5. re-up: `migration repair --status reverted` + `supabase db reset --version <06-M1>`: fingerprint = F06 (compared
#      at this version, so later features' migrations do not break it; 05 #27 pattern);
#   6. full reset (all migrations): tv_settings() exists, anon EXECUTE on tv_board is true.
# Local ephemeral stack only (CI db job, after 05_down.test.sh; each reset re-creates the 05 M3 cron job, so the next
# CI step switches it off again). Writes no rows and uses no phone number. TAP output.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

LAST05=20261211000001
V06=20261211000002
UP_FILE="$root/supabase/migrations/${V06}_tv_anon_read.sql"
DOWN_FILE="$root/supabase/migrations/down/${V06}_tv_anon_read.down.sql"

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "FAIL: 06_down.test.sh resets the database and runs only against the local stack (got a non-local DB_URL)"; exit 1 ;;
esac

tmp="$(mktemp -d)"
n=0
pass() { n=$((n + 1)); echo "ok $n - $1"; }
fail() { n=$((n + 1)); echo "not ok $n - $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
# Runs $1 as anon inside one transaction that is rolled back; prints the result or the error with its SQLSTATE
# (VERBOSITY verbose: "ERROR:  <sqlstate>: …"). Never fails the script by itself.
as_anon() {
  printf '%s\n' '\set VERBOSITY verbose' 'begin;' 'set local role anon;' \
    "set local request.jwt.claims = '{\"role\":\"anon\"}';" "$1" 'rollback;' \
    | psql "$DB_URL" -X -q -At -v ON_ERROR_STOP=1 2>&1 || true
}

cleanup() {
  status=$?
  rm -rf "$tmp"
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

command -v psql >/dev/null || fail "psql available" "psql is required on the runner"
command -v supabase >/dev/null || fail "supabase CLI available" "supabase CLI is required on the runner"
[ -f "$UP_FILE" ] || fail "06-M1 up file present" "missing supabase/migrations/${V06}_tv_anon_read.sql"
[ -f "$DOWN_FILE" ] || fail "06-M1 down file present" "missing supabase/migrations/down/${V06}_tv_anon_read.down.sql"
pass "06-M1 up and down files present"

TVB="public.tv_board(text)"
TVS="public.tv_settings()"

# --- snapshot helpers (05_down.test.sh formats) --------------------------------------------------------------------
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
tvs_absent() { q "select to_regprocedure('$TVS') is null and not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = 'tv_settings')"; }
anon_exec_tvb() { q "select has_function_privilege('anon', to_regprocedure('$TVB'), 'EXECUTE')"; }

# Whole-catalog fingerprint of public + private (identical to 05_down.test.sh), one line per object property, sorted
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
# The fingerprint names a function by `p.oid::regprocedure::text`, which drops the schema of a function visible on the
# session's search_path (public), so `public.tv_board(text)` prints as `tv_board(text)`. fn_prefix prints the exact
# line prefix the fingerprint uses for an existing function, rendered by the same cast in a session with the same
# settings; has_prefix tests whether a file has a line starting with that literal text.
fn_prefix() { q "select 'fn ' || to_regprocedure('$1')::regprocedure::text || ' -> '"; }
has_prefix() { awk -v p="$1" 'index($0, p) == 1 { f = 1 } END { exit !f }' "$2"; }

# --- 2. the 05 state ----------------------------------------------------------------------------------------------
out="$(supabase db reset --local --version "$LAST05" 2>&1)" || fail "reset to $LAST05 (last 05 migration)" "supabase db reset --version $LAST05 failed: $out"
pass "reset to $LAST05 (last 05 migration)"

S05="$(snap_fn "$TVB")"
case "$S05" in
  ?*' | true | '*' | sql | anon:false,authenticated:false,public:false,service_role:true')
    pass "05 snapshot of tv_board(text) non-empty: definer, sql, EXECUTE service_role only (anon false)" ;;
  *) fail "05 snapshot of tv_board(text) non-empty: definer, sql, EXECUTE service_role only (anon false)" "snapshot at $LAST05 = '$S05'" ;;
esac
[ "$(tvs_absent)" = t ] || fail "at $LAST05 tv_settings() does not exist" "public.tv_settings present at $LAST05"
pass "at $LAST05 tv_settings() does not exist"
[ "$(anon_exec_tvb)" = f ] || fail "at $LAST05 anon has no EXECUTE on tv_board(text)" "has_function_privilege(anon) is true at $LAST05"
pass "at $LAST05 anon has no EXECUTE on tv_board(text)"
fingerprint > "$tmp/f05"
fp_lines="$(wc -l < "$tmp/f05")"
P_TVB="$(fn_prefix "$TVB")"
[ "$P_TVB" = 'fn tv_board(text) -> ' ] || [ "$P_TVB" = 'fn public.tv_board(text) -> ' ] \
  || fail "F05 catalog fingerprint non-empty (incl. tv_board, no tv_settings)" "unexpected fingerprint prefix for tv_board: '$P_TVB'"
has_prefix "$P_TVB" "$tmp/f05" && ! grep -Eq '^fn (public\.)?tv_settings\(\) ' "$tmp/f05" && [ "$fp_lines" -gt 200 ] \
  || fail "F05 catalog fingerprint non-empty (incl. tv_board, no tv_settings)" "$fp_lines lines at $LAST05"
pass "F05 catalog fingerprint non-empty (incl. tv_board, no tv_settings)"

# --- 3. up (06-M1 via psql, one transaction) ----------------------------------------------------------------------
out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$UP_FILE" 2>&1)" \
  || fail "06-M1 up applies (psql -1 -f)" "psql -f $(basename "$UP_FILE") failed: $out"
pass "06-M1 up applies (psql -1 -f)"
out="$(supabase migration repair --local --status applied "$V06" 2>&1)" \
  || fail "migration repair marks $V06 applied" "supabase migration repair --status applied failed: $out"
pass "migration repair marks $V06 applied"

got="$(snap_fn "$TVB")"
want="${S05/anon:false/anon:true}"
[ "$want" != "$S05" ] || fail "after the up tv_board(text) = 05 snapshot except anon EXECUTE (now true)" "could not derive the expected snapshot from '$S05'"
[ "$got" = "$want" ] || fail "after the up tv_board(text) = 05 snapshot except anon EXECUTE (now true)" "got '$got', want '$want'"
pass "after the up tv_board(text) = 05 snapshot except anon EXECUTE (now true)"

got="$(q "select count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace
           where s.nspname = 'public' and p.proname = 'tv_settings'")"
[ "$got" = 1 ] && [ "$(q "select to_regprocedure('$TVS') is not null")" = t ] \
  || fail "after the up tv_settings() exists once, with no arguments" "$got public.tv_settings overloads; to_regprocedure('$TVS') null?"
pass "after the up tv_settings() exists once, with no arguments"
got="$(snap_fn "$TVS" | cut -d'|' -f2-)"
want=' true | search_path="" | s | integer | sql | anon:true,authenticated:false,public:false,service_role:true'
[ "$got" = "$want" ] \
  || fail "tv_settings(): security definer, search_path=\"\", STABLE, returns integer, language sql, EXECUTE anon + service_role only" "got '$got', want '$want'"
pass "tv_settings(): security definer, search_path=\"\", STABLE, returns integer, language sql, EXECUTE anon + service_role only"
got="$(q "select coalesce(string_agg(g, ',' order by g collate \"C\"), '')
            from (select distinct case a.grantee when 0 then 'public' else a.grantee::regrole::text end as g
                    from pg_proc p, aclexplode(p.proacl) a
                   where p.oid = to_regprocedure('$TVS') and a.privilege_type = 'EXECUTE'
                     and a.grantee <> p.proowner) x")"
[ "$got" = "anon,service_role" ] \
  || fail "tv_settings() ACL: EXECUTE granted to exactly anon and service_role (besides the owner)" "grantees '$got'"
pass "tv_settings() ACL: EXECUTE granted to exactly anon and service_role (besides the owner)"
got="$(as_anon 'select public.tv_settings();')"
[ "$got" = 2000 ] || fail "as anon (rolled back) select public.tv_settings() = 2000" "got '$got'"
pass "as anon (rolled back) select public.tv_settings() = 2000"
[ "$(anon_exec_tvb)" = t ] || fail "after the up anon has EXECUTE on tv_board(text) (non-vacuity: the up was applied)" "has_function_privilege(anon) is false after the up"
pass "after the up anon has EXECUTE on tv_board(text) (non-vacuity: the up was applied)"
fingerprint > "$tmp/f06"
P_TVS="$(fn_prefix "$TVS")"
[ "$P_TVS" = 'fn tv_settings() -> ' ] || [ "$P_TVS" = 'fn public.tv_settings() -> ' ] \
  || fail "F06 differs from F05 and holds tv_settings() (non-vacuity)" "unexpected fingerprint prefix for tv_settings: '$P_TVS'"
has_prefix "${P_TVS}integer " "$tmp/f06" && ! cmp -s "$tmp/f05" "$tmp/f06" \
  || fail "F06 differs from F05 and holds tv_settings() (non-vacuity)" "fingerprint after the up equals F05 or lacks tv_settings()"
pass "F06 differs from F05 and holds tv_settings() (non-vacuity)"

# --- 4. down (06-M1 down via psql, one transaction) ---------------------------------------------------------------
out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$DOWN_FILE" 2>&1)" \
  || fail "06-M1 down applies (psql -1 -f down/$(basename "$DOWN_FILE"))" "$out"
pass "06-M1 down applies (psql -1 -f down/$(basename "$DOWN_FILE"))"

[ "$(tvs_absent)" = t ] || fail "after the down tv_settings() is gone from the catalog" "public.tv_settings still present"
pass "after the down tv_settings() is gone from the catalog"
got="$(as_anon 'select public.tv_settings();')"
case "$got" in
  *"ERROR:  42883:"*) pass "after the down anon select public.tv_settings() fails with 42883 (undefined function)" ;;
  *) fail "after the down anon select public.tv_settings() fails with 42883 (undefined function)" "got '$got'" ;;
esac
got="$(snap_fn "$TVB")"
[ "$got" = "$S05" ] || fail "after the down tv_board(text) = 05 snapshot exactly (body, attributes, EXECUTE)" "got '$got', 05 snapshot '$S05'"
pass "after the down tv_board(text) = 05 snapshot exactly (body, attributes, EXECUTE)"
[ "$(q "select has_function_privilege('service_role', to_regprocedure('$TVB'), 'EXECUTE')
           and not has_function_privilege('anon', to_regprocedure('$TVB'), 'EXECUTE')
           and not has_function_privilege('authenticated', to_regprocedure('$TVB'), 'EXECUTE')
           and not has_function_privilege('public', to_regprocedure('$TVB'), 'EXECUTE')")" = t ] \
  || fail "after the down service_role still executes tv_board(text); anon, authenticated, PUBLIC do not" "EXECUTE flags differ"
pass "after the down service_role still executes tv_board(text); anon, authenticated, PUBLIC do not"
got="$(as_anon "select count(*) from public.tv_board('zz-down-06');")"
case "$got" in
  *"ERROR:  42501:"*) pass "after the down anon select count(*) from public.tv_board('zz-down-06') fails with 42501" ;;
  *) fail "after the down anon select count(*) from public.tv_board('zz-down-06') fails with 42501" "got '$got'" ;;
esac
fingerprint > "$tmp/f_down"
cmp -s "$tmp/f05" "$tmp/f_down" \
  || fail "after the down the catalog (public + private) = F05 (nothing else changed)" "$(fp_diff "$tmp/f05" "$tmp/f_down")"
pass "after the down the catalog (public + private) = F05 (nothing else changed)"

# --- 5. re-up at the 06-M1 version ---------------------------------------------------------------------------------
out="$(supabase migration repair --local --status reverted "$V06" 2>&1)" \
  || fail "migration repair marks $V06 reverted" "$out"
pass "migration repair marks $V06 reverted"
out="$(supabase db reset --local --version "$V06" 2>&1)" \
  || fail "supabase db reset --version $V06 re-applies 06-M1" "$out"
pass "supabase db reset --version $V06 re-applies 06-M1"
fingerprint > "$tmp/f_reup"
cmp -s "$tmp/f06" "$tmp/f_reup" \
  || fail "after the re-up the catalog = F06 (06 grants and tv_settings() back exactly)" "$(fp_diff "$tmp/f06" "$tmp/f_reup")"
pass "after the re-up the catalog = F06 (06 grants and tv_settings() back exactly)"

# --- 6. full reset (all migrations) ---------------------------------------------------------------------------------
supabase db reset --local >/dev/null 2>&1 || fail "final full reset (all migrations)" "supabase db reset failed"
[ "$(q "select to_regprocedure('$TVS') is not null")" = t ] && [ "$(anon_exec_tvb)" = t ] \
  || fail "final full reset: tv_settings() exists and anon has EXECUTE on tv_board(text)" "tv_settings missing or anon EXECUTE false"
pass "final full reset: tv_settings() exists and anon has EXECUTE on tv_board(text)"
echo "1..$n"
