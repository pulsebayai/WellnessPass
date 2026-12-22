#!/usr/bin/env bash
# 09 step S3 (09 spec AC-4, AC-5, "Down test" D-4 (a), Test strategy; plan S3): the 09 down
# (down/20261221000001_tv_center.down.sql) restores the 08-B catalog exactly, takes anon back to EXECUTE on exactly
# {tv_board(text), tv_settings()} while both still answer, keeps every centers row, and 09-M1 re-applies cleanly.
# Sequence (spec "Down test" (a)):
#   1. guard first: DB_URL must be the local stack (127.0.0.1 / localhost), else FAIL before any psql call;
#      `supabase db reset --version 20261217000001` (08-B M 1701); snapshot F08B = the whole-catalog fingerprint of
#      public + private (05/06/07/07b/08b_down.test.sh query); non-vacuity: tv_center absent, tv_board and
#      tv_settings present, anon EXECUTE on exactly those two public definers;
#   2. up 09-M1 (`psql -1 -f`) + `migration repair --status applied`; tv_center(text): sql, STABLE, SECURITY DEFINER,
#      search_path="", returns text, EXECUTE anon + service_role only; catalog change F08B -> F09 is exactly one added
#      `fn` line `tv_center(text)`; anon public definer set = {tv_board, tv_center, tv_settings}; anon tv_center on an
#      active center created here -> its name; on an inactive one and an unknown slug -> null (rolled back);
#   3. down -> tv_center gone; catalog = F08B; anon call -> 42883; anon set back to {tv_board, tv_settings}; anon
#      tv_board (unknown slug, 0 rows) and tv_settings (1000-30000) still answer; centers rows unchanged;
#   4. re-up 09-M1 over that data -> catalog = F09, anon name again;
#   5. `migration repair --status reverted` + `supabase db reset --version 20261221000001` -> catalog = F09; final
#      plain `supabase db reset` with an object check.
# Local ephemeral stack only (CI db job, after 08b_down.test.sh; each reset re-creates the 05 M3 cron job, so the next
# CI step switches it off again). Writes data: refuses any non-local DB before any psql call. Test data: two centers
# only (slugs e2e-down09, e2e-down09-off), no person rows, no phone (docs/test-data.md); the stack is reset after.
# TAP output with a fixed plan; any missing line fails the run.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

PLAN=17
V8=20261217000001
V9=20261221000001
M9_UP="$root/supabase/migrations/${V9}_tv_center.sql"
M9_DOWN="$root/supabase/migrations/down/${V9}_tv_center.down.sql"

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
# Host-anchored (07_down precedent): the authority's host must be 127.0.0.1 or localhost.
if ! [[ "$DB_URL" =~ ^postgres(ql)?://[^@/?#]*@(127\.0\.0\.1|localhost):[0-9]+(/|$) ]]; then
  echo "FAIL: 09_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1
fi

echo "1..$PLAN"
tmp="$(mktemp -d)"
n=0
pass() { n=$((n + 1)); echo "ok $n - 09_down: $1"; }
fail() { n=$((n + 1)); echo "not ok $n - 09_down: $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
apply() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -1 -f "$1" 2>&1; }   # one file, one transaction
# Runs $1 as anon inside one transaction that is rolled back; prints the result or the error with its SQLSTATE
# (VERBOSITY verbose: "ERROR:  <sqlstate>: …"). Never fails the script by itself (06_down precedent).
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

T1="psql and supabase CLI available; 09-M1 up and down files present"
command -v psql >/dev/null || fail "$T1" "psql is required on the runner"
command -v supabase >/dev/null || fail "$T1" "supabase CLI is required on the runner"
for f in "$M9_UP" "$M9_DOWN"; do
  [ -f "$f" ] || fail "$T1" "missing ${f#"$root"/}"
done
pass "$T1"

TVC="public.tv_center(text)"
tvc_exists() { q "select to_regprocedure('$TVC') is not null"; }
# Public SECURITY DEFINER functions anon may EXECUTE (extension members excluded), sorted, comma-separated.
anon_set() {
  q "select coalesce(string_agg(p.oid::regprocedure::text, ',' order by p.oid::regprocedure::text collate \"C\"), '')
       from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef
        and has_function_privilege('anon', p.oid, 'EXECUTE')
        and p.oid not in (select objid from pg_depend where deptype = 'e')"
}
ANON8='tv_board(text),tv_settings()'
ANON9='tv_board(text),tv_center(text),tv_settings()'
# definer | search_path | volatility | result | language | EXECUTE per role, for tv_center(text)
tvc_attrs() {
  q "select coalesce((select p.prosecdef::text || ' | ' || coalesce(array_to_string(p.proconfig, ','), '') || ' | '
                             || p.provolatile::text || ' | ' || pg_get_function_result(p.oid) || ' | ' || l.lanname
                             || ' | ' || (select string_agg(r || ':' || has_function_privilege(r, p.oid, 'EXECUTE')::text,
                                                            ',' order by r collate \"C\")
                                            from unnest(array['public', 'anon', 'authenticated', 'service_role']) r)
                        from pg_proc p join pg_language l on l.oid = p.prolang
                       where p.oid = to_regprocedure('$TVC')), '')"
}
centers_rows() {
  q "select count(*) || ' ' || md5(coalesce(string_agg(to_jsonb(c)::text, ',' order by c.id), '')) from public.centers c"
}

# Whole-catalog fingerprint of public + private (identical to 05/06/07/07b_down.test.sh), one line per object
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

# --- 1. the 08-B state (F08B) ----------------------------------------------------------------------------------------
T2="reset to $V8 (08-B M 1701); tv_center(text) does not exist"
out="$(supabase db reset --local --version "$V8" 2>&1)" || fail "$T2" "supabase db reset --version $V8 failed: $out"
[ "$(tvc_exists)" = f ] || fail "$T2" "tv_center(text) exists after reset to $V8"
pass "$T2"

fingerprint > "$tmp/f08b"
fp_lines="$(wc -l < "$tmp/f08b")"
T3="F08B catalog fingerprint non-empty (tv_board, tv_settings, admin_add_menu_item present, no tv_center); anon EXECUTE on exactly {tv_board(text), tv_settings()}"
got="$(anon_set)"
[ "$fp_lines" -gt 200 ] && grep -Eq '^fn (public\.)?tv_board\(text\)' "$tmp/f08b" \
  && grep -Eq '^fn (public\.)?tv_settings\(\)' "$tmp/f08b" \
  && grep -Eq '^fn (public\.)?admin_add_menu_item\(' "$tmp/f08b" \
  && ! grep -Eq '^fn (public\.)?tv_center\(' "$tmp/f08b" \
  && [ "$got" = "$ANON8" ] \
  || fail "$T3" "$fp_lines lines at $V8; anon set '$got'"
pass "$T3"

# --- 2. up 09-M1 -------------------------------------------------------------------------------------------------------
out="$(apply "$M9_UP")" || fail "09-M1 applies (psql -1 -f)" "$out"
pass "09-M1 applies (psql -1 -f)"
out="$(supabase migration repair --local --status applied "$V9" 2>&1)" || fail "migration repair marks $V9 applied" "$out"
pass "migration repair marks $V9 applied"

T6='tv_center(text): SECURITY DEFINER, search_path="", STABLE, returns text, language sql, EXECUTE anon + service_role only'
want='true | search_path="" | s | text | sql | anon:true,authenticated:false,public:false,service_role:true'
got="$(tvc_attrs)"
[ "$got" = "$want" ] || fail "$T6" "got '$got', want '$want'"
pass "$T6"

fingerprint > "$tmp/f09"
T7="catalog change F08B -> F09 is exactly one added fn line, tv_center(text) (no table, column, view, policy or other grant change)"
diff "$tmp/f08b" "$tmp/f09" | grep '^[<>]' > "$tmp/d_up" || true
added_ok=1
[ "$(grep -c '^<' "$tmp/d_up" || true)" = 0 ] || added_ok=0
[ "$(grep -c '^>' "$tmp/d_up" || true)" = 1 ] || added_ok=0
[ "$(grep -Ec '^> fn (public\.)?tv_center\(text\) ' "$tmp/d_up" || true)" = 1 ] || added_ok=0
[ "$added_ok" = 1 ] || fail "$T7" "$(cut -c1-200 "$tmp/d_up" | head -n 10 | tr '\n' ' ')"
pass "$T7"

T8="after the up anon EXECUTE on exactly {tv_board(text), tv_center(text), tv_settings()}"
got="$(anon_set)"
[ "$got" = "$ANON9" ] || fail "$T8" "anon set '$got', want '$ANON9'"
pass "$T8"

# Two centers as owner (no person rows): one active, one inactive.
CEN=00000000-0000-4000-8000-0000000c9009
CENOFF=00000000-0000-4000-8000-0000000c9010
T9="anon tv_center: active center created here -> its name; inactive center and unknown slug -> null"
q "insert into public.centers (id, slug, name) values ('$CEN', 'e2e-down09', 'E2E Down09 Center');
   insert into public.centers (id, slug, name, is_active, deactivated_at)
   values ('$CENOFF', 'e2e-down09-off', 'E2E Down09 Closed', false, now());" >/dev/null 2>"$tmp/err" \
  || fail "$T9" "$(cat "$tmp/err")"
got="$(as_anon "select coalesce(public.tv_center('e2e-down09'), '<null>') || '|' || coalesce(public.tv_center('e2e-down09-off'), '<null>') || '|' || coalesce(public.tv_center('zz-down-09'), '<null>');")"
[ "$got" = 'E2E Down09 Center|<null>|<null>' ] || fail "$T9" "got '$got'"
pass "$T9"

centers_rows > "$tmp/centers_before"

# --- 3. down ---------------------------------------------------------------------------------------------------------
out="$(apply "$M9_DOWN")" || fail "apply down/$(basename "$M9_DOWN") (psql -1 -f); tv_center(text) is gone" "$out"
[ "$(tvc_exists)" = f ] || fail "apply down/$(basename "$M9_DOWN") (psql -1 -f); tv_center(text) is gone" "tv_center(text) still exists"
pass "apply down/$(basename "$M9_DOWN") (psql -1 -f); tv_center(text) is gone"
fingerprint > "$tmp/f_down"
cmp -s "$tmp/f08b" "$tmp/f_down" || fail "after the down catalog = F08B (whole fingerprint)" "$(fp_diff "$tmp/f08b" "$tmp/f_down")"
pass "after the down catalog = F08B (whole fingerprint)"

T12="after the down anon select public.tv_center('e2e-down09') fails with 42883 (undefined function)"
got="$(as_anon "select public.tv_center('e2e-down09');")"
case "$got" in
  *"ERROR:  42883:"*) pass "$T12" ;;
  *) fail "$T12" "got '$got'" ;;
esac

T13="after the down anon EXECUTE back to exactly {tv_board(text), tv_settings()}; anon tv_board (unknown slug -> 0 rows) and tv_settings (1000-30000) still answer; centers rows unchanged"
why=''
got="$(anon_set)"; [ "$got" = "$ANON8" ] || why="$why anon set '$got';"
got="$(as_anon "select count(*) from public.tv_board('zz-down-09');")"; [ "$got" = 0 ] || why="$why tv_board '$got';"
got="$(as_anon 'select public.tv_settings();')"
if [[ "$got" =~ ^[0-9]+$ ]] && [ "$got" -ge 1000 ] && [ "$got" -le 30000 ]; then :; else why="$why tv_settings '$got';"; fi
centers_rows > "$tmp/centers_after"
cmp -s "$tmp/centers_before" "$tmp/centers_after" || why="$why centers rows differ;"
[ -z "$why" ] || fail "$T13" "$why"
pass "$T13"

# --- 4. re-up over that data -------------------------------------------------------------------------------------------
T14="re-up 09-M1 over the data (psql -1 -f): catalog = F09 and anon tv_center('e2e-down09') -> its name again"
out="$(apply "$M9_UP")" || fail "$T14" "$out"
fingerprint > "$tmp/f_reup"
cmp -s "$tmp/f09" "$tmp/f_reup" || fail "$T14" "$(fp_diff "$tmp/f09" "$tmp/f_reup")"
got="$(as_anon "select public.tv_center('e2e-down09');")"
[ "$got" = 'E2E Down09 Center' ] || fail "$T14" "got '$got'"
pass "$T14"

# --- 5. clean re-up at the 09-M1 version, then a full reset ------------------------------------------------------------
out="$(supabase migration repair --local --status reverted "$V9" 2>&1)" || fail "migration repair marks $V9 reverted" "$out"
pass "migration repair marks $V9 reverted"
out="$(supabase db reset --local --version "$V9" 2>&1)" || fail "supabase db reset --version $V9 re-applies 09-M1: catalog = F09" "$out"
fingerprint > "$tmp/f_reset9"
cmp -s "$tmp/f09" "$tmp/f_reset9" || fail "supabase db reset --version $V9 re-applies 09-M1: catalog = F09" "$(fp_diff "$tmp/f09" "$tmp/f_reset9")"
pass "supabase db reset --version $V9 re-applies 09-M1: catalog = F09"
T17="final full reset (all migrations): tv_center(text) present, anon EXECUTE on exactly {tv_board(text), tv_center(text), tv_settings()}"
supabase db reset --local >/dev/null 2>&1 || fail "$T17" "supabase db reset failed"
got="$(anon_set)"
[ "$(tvc_exists)" = t ] && [ "$got" = "$ANON9" ] || fail "$T17" "tv_center exists=$(tvc_exists); anon set '$got'"
pass "$T17"

[ "$n" = "$PLAN" ] || { echo "not ok $((n + 1)) - 09_down: TAP plan: ran $n tests, planned $PLAN"; echo "FAIL: plan mismatch"; exit 1; }
