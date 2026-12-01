#!/usr/bin/env bash
# AC-30 (02 step 15): M4 20261201000004_drop_app_role.
# - backfills one platform_admin assignment + one system audit row per platform_admin profile;
# - drops profiles.app_role and type public.app_role;
# - aborts when a staff/admin profile has a phone outside ^\+9190000[0-9]{5}$ (app_role left intact);
# - migrations newer than M4 are rolled back first (newest first, own down script + repair --status reverted);
# - the 02 downs (04 → 01) run cleanly, 04.down restores app_role, then the ups apply again.
# Local ephemeral stack only (CI db job, after `supabase test db`). Writes data: refuses any non-local DB.
# Test data: +91 90000 0xxxx numbers only. The abort case uses +910000000001 (cannot be anyone's number) in
# a throwaway DB after dropping the profiles phone check there; it never leaves this local stack.
# Ends with `supabase db reset`, so the stack is back to all migrations and no data.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

M3=20261201000003
VERSIONS_02=(20261201000001 20261201000002 20261201000003 20261201000004)
DOWN_DIR="$root/supabase/migrations/down"
M4=20261201000004
# Migrations newer than M4 (e.g. 20261202000001, 03's later), newest first. Discovered from the files so the
# test keeps working as features add migrations; each must have a down script (checked before rolling back).
NEWER_VERSIONS=()
while IFS= read -r v; do [ -n "$v" ] && NEWER_VERSIONS+=("$v"); done < <(
  for f in "$root"/supabase/migrations/*.sql; do
    b="$(basename "$f")"; v="${b%%_*}"
    case "$v" in *[!0-9]*|'') continue ;; esac
    if [ "$v" -gt "$M4" ]; then echo "$v"; fi
  done | sort -r)

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "FAIL: 02_app_role.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1 ;;
esac

n=0
pass() { n=$((n + 1)); echo "ok $n - $1"; }
fail() { n=$((n + 1)); echo "not ok $n - $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
reset_to_m3() { supabase db reset --local --version "$M3" >/dev/null 2>&1 || fail "reset to $M3" "supabase db reset --version $M3 failed"; }

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

PA1=00000000-0000-4000-8000-0000000a0001
PA2=00000000-0000-4000-8000-0000000a0002
STAFF=00000000-0000-4000-8000-0000000a0003
ADMIN=00000000-0000-4000-8000-0000000a0004
MEMBER=00000000-0000-4000-8000-0000000a0005

# auth.users + profiles with legacy app_role (01 shape). Phones in the fixture range only.
seed_legacy_profiles() {
  q "
  insert into auth.users (id, instance_id, aud, role, email, phone) values
    ('$PA1',    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-$PA1@users.wellnesspass.invalid',    '919000000004'),
    ('$PA2',    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-$PA2@users.wellnesspass.invalid',    '919000000006'),
    ('$STAFF',  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-$STAFF@users.wellnesspass.invalid',  '919000000002'),
    ('$ADMIN',  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-$ADMIN@users.wellnesspass.invalid',  '919000000003'),
    ('$MEMBER', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-$MEMBER@users.wellnesspass.invalid', '919000000001');
  insert into public.profiles (id, display_name, phone_e164, app_role) values
    ('$PA1',    'E2E Platform Admin', '+919000000004', 'platform_admin'),
    ('$PA2',    'E2E Platform Admin Two', '+919000000006', 'platform_admin'),
    ('$STAFF',  'E2E Staff', '+919000000002', 'staff'),
    ('$ADMIN',  'E2E Admin', '+919000000003', 'admin'),
    ('$MEMBER', 'E2E Member', '+919000000001', 'member');" \
    || fail "seed legacy profiles" "could not insert legacy profiles with app_role at $M3"
}

column_exists() { q "select count(*) from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='app_role'"; }
type_exists() { q "select count(*) from pg_type t join pg_namespace s on s.oid=t.typnamespace where s.nspname='public' and t.typname='app_role'"; }

# Asserts the M4 end state for the seeded profiles. $1 = label (first apply / re-apply).
assert_m4_state() {
  local label="$1"
  [ "$(column_exists)" = 0 ] || fail "$label: profiles.app_role is gone" "public.profiles.app_role still exists after applying all migrations"
  pass "$label: profiles.app_role is gone"
  [ "$(type_exists)" = 0 ] || fail "$label: type public.app_role is gone" "type public.app_role still exists after applying all migrations"
  pass "$label: type public.app_role is gone"

  local got
  got="$(q "select string_agg(user_id::text || ':' || cnt, ',' order by user_id) from (
            select user_id, count(*) cnt from public.role_assignments
             where role='platform_admin' and center_id is null and revoked_at is null group by user_id) x")"
  [ "$got" = "$PA1:1,$PA2:1" ] \
    || fail "$label: exactly 1 platform_admin assignment per platform_admin profile" "active platform_admin assignments per user = '$got', expected '$PA1:1,$PA2:1'"
  pass "$label: exactly 1 platform_admin assignment per platform_admin profile"

  got="$(q "select count(*) from public.role_assignments where user_id in ('$STAFF','$ADMIN','$MEMBER')")"
  [ "$got" = 0 ] || fail "$label: staff/admin/member profiles get no assignment from M4" "$got assignments created for non-platform_admin profiles (the seed re-assigns them)"
  pass "$label: staff/admin/member profiles get no assignment from M4"

  got="$(q "select count(*) from public.profiles where id in ('$PA1','$PA2','$STAFF','$ADMIN','$MEMBER')")"
  [ "$got" = 5 ] || fail "$label: every profile survives M4" "expected 5 profiles, got $got"
  pass "$label: every profile survives M4"

  got="$(q "select string_agg(ra.user_id::text || ':' || cnt, ',' order by ra.user_id) from (
            select a.object_id, count(*) cnt from public.audit_events a
             where a.actor_id is null and a.actor_role='system' and a.action='role.assigned'
               and a.object_type='role_assignment' and a.center_id is null
               and a.reason = 'migration 02: app_role → role_assignments'
             group by a.object_id) x
          join public.role_assignments ra on ra.id = x.object_id and ra.role='platform_admin'")"
  [ "$got" = "$PA1:1,$PA2:1" ] \
    || fail "$label: exactly 1 system audit row per platform_admin profile" "system role.assigned audit rows per platform_admin = '$got', expected '$PA1:1,$PA2:1'"
  got="$(q "select count(*) from public.audit_events")"
  [ "$got" = 2 ] || fail "$label: exactly 1 system audit row per platform_admin profile" "expected 2 audit rows in total, got $got"
  got="$(q "select count(*) from public.audit_events a join public.role_assignments ra on ra.id=a.object_id
             where a.after = jsonb_build_object('user_id', ra.user_id, 'role', 'platform_admin') and a.before is null")"
  [ "$got" = 2 ] || fail "$label: exactly 1 system audit row per platform_admin profile" "audit after must be {user_id, role:'platform_admin'} with before null; matching rows = $got, expected 2"
  pass "$label: exactly 1 system audit row per platform_admin profile"
}

command -v psql >/dev/null || fail "psql available" "psql is required on the runner"
command -v supabase >/dev/null || fail "supabase CLI available" "supabase CLI is required on the runner"

# --- 1. backfill + drop -------------------------------------------------------------------------------
reset_to_m3
[ "$(column_exists)" = 1 ] || fail "at $M3 profiles.app_role exists" "reset to $M3 has no profiles.app_role"
pass "at $M3 profiles.app_role exists"
seed_legacy_profiles
out="$(supabase migration up --local 2>&1)" || fail "migration up applies M4 with fixture-range staff/admin" "supabase migration up failed: $out"
pass "migration up applies M4 with fixture-range staff/admin"
assert_m4_state "first apply"

# --- 2. downs 04 → 01, then ups again ----------------------------------------------------------------
# Give the staff/admin profiles active center roles so 04.down's backfill is observable.
q "insert into public.centers (id, slug, name) values ('00000000-0000-4000-8000-0000000c0001', 'e2e-center', 'E2E Center');
   insert into public.role_assignments (user_id, role, center_id) values
     ('$STAFF', 'staff',        '00000000-0000-4000-8000-0000000c0001'),
     ('$ADMIN', 'center_admin', '00000000-0000-4000-8000-0000000c0001');" \
  || fail "add center roles before the downs" "could not insert center + staff/center_admin assignments"

# Roll back every migration newer than M4 first (newest first), so the 02 downs run on the M4 shape and
# `supabase migration up` re-applies all of them in order. No pass() here: the assertion count stays 1..29.
for v in "${NEWER_VERSIONS[@]}"; do
  f="$(ls "$DOWN_DIR"/"$v"_*.down.sql 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] || fail "down script for newer migration $v exists" "no $DOWN_DIR/${v}_*.down.sql; every migration newer than $M4 needs a down script"
  out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$f" 2>&1)" || fail "newer down $(basename "$f") runs cleanly" "$out"
  out="$(supabase migration repair --local --status reverted "$v" 2>&1)" \
    || fail "migration repair marks newer migration $v reverted" "$out"
done

for i in 3 2 1 0; do
  v="${VERSIONS_02[$i]}"
  f="$(ls "$DOWN_DIR"/"$v"_*.down.sql 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] || fail "down script for $v exists" "no $DOWN_DIR/${v}_*.down.sql"
  out="$(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -1 -f "$f" 2>&1)" || fail "down $(basename "$f") runs cleanly" "$out"
  pass "down $(basename "$f") runs cleanly"
  if [ "$i" = 3 ]; then
    [ "$(column_exists)" = 1 ] && [ "$(type_exists)" = 1 ] \
      || fail "04.down restores profiles.app_role and type public.app_role" "column=$(column_exists) type=$(type_exists) after 04.down"
    pass "04.down restores profiles.app_role and type public.app_role"
    got="$(q "select string_agg(id::text || ':' || app_role, ',' order by id) from public.profiles")"
    want="$PA1:platform_admin,$PA2:platform_admin,$STAFF:staff,$ADMIN:admin,$MEMBER:member"
    [ "$got" = "$want" ] || fail "04.down backfills app_role from active assignments" "app_role after 04.down = '$got', expected '$want'"
    pass "04.down backfills app_role from active assignments"
    got="$(q "select count(*) from information_schema.columns where table_schema='public' and table_name='profiles'
               and column_name='app_role' and is_nullable='NO' and column_default like '''member''%'")"
    [ "$got" = 1 ] || fail "04.down: app_role is not null default 'member'" "app_role column shape differs from 01"
    pass "04.down: app_role is not null default 'member'"
    got="$(q "select has_type_privilege('service_role', 'public.app_role', 'USAGE')::text")"
    [ "$got" = true ] || fail "04.down grants usage on type app_role to service_role" "service_role has no USAGE on public.app_role"
    pass "04.down grants usage on type app_role to service_role"
  fi
done

got="$(q "select count(*) from pg_class c join pg_namespace s on s.oid=c.relnamespace
           where s.nspname='public' and c.relname in ('centers','role_assignments','audit_events','idempotency_keys','my_role_assignments')")"
[ "$got" = 0 ] || fail "after the downs no 02 tables or views remain" "$got 02 relations remain after 01.down"
[ "$(q "select count(*) from pg_namespace where nspname='private'")" = 0 ] || fail "after the downs no 02 tables or views remain" "schema private remains after 01.down"
pass "after the downs no 02 tables or views remain"

out="$(supabase migration repair --local --status reverted "${VERSIONS_02[@]}" 2>&1)" \
  || fail "migration repair marks the 02 versions reverted" "$out"
pass "migration repair marks the 02 versions reverted"
# Center roles came back as app_role staff/admin (fixture phones), so M4 must apply again without aborting.
out="$(supabase migration up --local 2>&1)" || fail "ups M1–M4 apply again after the downs" "supabase migration up failed: $out"
pass "ups M1–M4 apply again after the downs"
assert_m4_state "re-apply"

# --- 3. abort on a non-fixture staff/admin phone --------------------------------------------------------
reset_to_m3
q "do \$\$ declare c text; begin
     select conname into c from pg_constraint
      where conrelid = 'public.profiles'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%phone_e164%';
     execute format('alter table public.profiles drop constraint %I', c);
   end \$\$;
   insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$ADMIN', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-$ADMIN@users.wellnesspass.invalid', '910000000001');
   insert into public.profiles (id, display_name, phone_e164, app_role) values ('$ADMIN', 'E2E Admin', '+910000000001', 'admin');" \
  || fail "throwaway DB: non-fixture admin inserted" "could not set up the abort case"
pass "throwaway DB: non-fixture admin inserted"
if out="$(supabase migration up --local 2>&1)"; then
  fail "migration up aborts on a non-fixture staff/admin" "migration up succeeded with an admin at +910000000001"
fi
case "$out" in
  *"non-fixture staff/admin profiles exist"*) pass "migration up aborts on a non-fixture staff/admin" ;;
  *) fail "migration up aborts on a non-fixture staff/admin" "migration up failed without 'non-fixture staff/admin profiles exist': $out" ;;
esac
[ "$(column_exists)" = 1 ] && [ "$(type_exists)" = 1 ] \
  || fail "aborted M4 leaves app_role intact" "column=$(column_exists) type=$(type_exists) after the abort"
[ "$(q "select app_role from public.profiles where id='$ADMIN'")" = admin ] \
  || fail "aborted M4 leaves app_role intact" "the admin profile lost app_role"
[ "$(q "select count(*) from public.role_assignments")" = 0 ] && [ "$(q "select count(*) from public.audit_events")" = 0 ] \
  || fail "aborted M4 writes nothing" "assignments or audit rows exist after the abort"
pass "aborted M4 leaves app_role intact and writes nothing"

# --- 4. back to a clean stack ---------------------------------------------------------------------------
supabase db reset --local >/dev/null 2>&1 || fail "final supabase db reset" "supabase db reset failed"
pass "final supabase db reset"
echo "1..$n"
