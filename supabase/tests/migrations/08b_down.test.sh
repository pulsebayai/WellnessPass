#!/usr/bin/env bash
# 08-B step B4 (08-B spec "Down script", Test strategy §6; plan-08b.md B4; R-T3 (a)): the 08-B down
# (down/20261217000001_admin_menu.down.sql) restores the 07-B catalog with menu data written through the 08-B
# functions still in place, keeps every row, leaves ops_upsert_menu_item working, and M 1701 re-applies cleanly over
# that data.
# Sequence (spec §6 steps 1–5):
#   1. guard first: DB_URL must be the local stack (127.0.0.1 / localhost), else FAIL before any psql call;
#      `supabase db reset --version 20261215000002` (07-B M5); snapshot F07B = the whole-catalog fingerprint of
#      public + private (05/06/07/07b_down.test.sh query); non-vacuity: none of the six 08-B functions exists;
#   2. up M 1701 (`psql -1 -f`) + `migration repair --status applied`; the six functions exist (the four public ones
#      SECURITY DEFINER, EXECUTE service_role only); the catalog change F07B → F08B is exactly six added `fn` lines;
#      data through the real functions as owner at a center created here (menu seeded via ops_upsert_menu_item):
#      add, rename, deactivate, reorder (4 menu.* audit rows), one member check-in naming the renamed item;
#   3. down → the six functions gone; catalog = F07B; every menu_items row (labels, sort_order, is_active, codes), the
#      4 menu.* audit rows, the visit and its orders (and ledger, keys) unchanged; ops_upsert_menu_item still works;
#   4. re-up M 1701 over that data → succeeds; catalog = F08B; a new add works;
#   5. `migration repair --status reverted` + `supabase db reset --version 20261217000001` → catalog = F08B; final plain
#      `supabase db reset` with an object check.
# Local ephemeral stack only (CI db job, after 07b_down.test.sh; each reset re-creates the 05 M3 cron job, so the next
# CI step switches it off again). Writes data: refuses any non-local DB before any psql call. Test data: center admin
# +91 90000 07093, member +91 90000 67093 (D-38 pool; docs/test-data.md); the stack is reset after. TAP output with a
# fixed plan; any missing line fails the run.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

PLAN=18
V07B=20261215000002
V8=20261217000001
M8_UP="$root/supabase/migrations/${V8}_admin_menu.sql"
M8_DOWN="$root/supabase/migrations/down/${V8}_admin_menu.down.sql"

if [ -z "${DB_URL:-}" ]; then
  DB_URL="$(supabase status -o env 2>/dev/null | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')"
fi
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
# Host-anchored (07_down precedent): the authority's host must be 127.0.0.1 or localhost.
if ! [[ "$DB_URL" =~ ^postgres(ql)?://[^@/?#]*@(127\.0\.0\.1|localhost):[0-9]+(/|$) ]]; then
  echo "FAIL: 08b_down.test.sh writes data and runs only against the local stack (got a non-local DB_URL)"; exit 1
fi

echo "1..$PLAN"
tmp="$(mktemp -d)"
n=0
pass() { n=$((n + 1)); echo "ok $n - 08b_down: $1"; }
fail() { n=$((n + 1)); echo "not ok $n - 08b_down: $1"; echo "FAIL: $2"; exit 1; }
q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
apply() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -1 -f "$1" 2>&1; }   # one file, one transaction

cleanup() {
  status=$?
  rm -rf "$tmp"
  if [ "$status" -ne 0 ]; then supabase db reset --local >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

T1="psql and supabase CLI available; 08-B up and down files present"
command -v psql >/dev/null || fail "$T1" "psql is required on the runner"
command -v supabase >/dev/null || fail "$T1" "supabase CLI is required on the runner"
for f in "$M8_UP" "$M8_DOWN"; do
  [ -f "$f" ] || fail "$T1" "missing ${f#"$root"/}"
done
pass "$T1"

# The six M 1701 functions (spec "M 1701 contents"; the down drops exactly these).
PUB_FNS=("public.admin_add_menu_item(uuid, uuid, text, uuid, public.menu_item_kind, text)"
         "public.admin_rename_menu_item(uuid, uuid, text, uuid, uuid, text, text)"
         "public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean)"
         "public.admin_reorder_menu_items(uuid, uuid, text, uuid, public.menu_item_kind, uuid[], uuid[])")
PRIV_FNS=("private.menu_label(text)" "private.menu_center_check(uuid, text, uuid)")
ALL_FNS=("${PUB_FNS[@]}" "${PRIV_FNS[@]}")
OPS_FN="public.ops_upsert_menu_item(uuid, public.menu_item_kind, text, text, integer, boolean)"

# Number of the six functions that exist.
n_fns() {
  local c=0 f
  for f in "${ALL_FNS[@]}"; do [ "$(q "select to_regprocedure('$f') is not null")" = t ] && c=$((c + 1)); done
  echo "$c"
}
# definer | EXECUTE per role, for one function (07b_down snap_fn subset)
fn_attrs() {
  q "select coalesce((select p.prosecdef::text || ' | ' ||
                             (select string_agg(r || ':' || has_function_privilege(r, p.oid, 'EXECUTE')::text, ','
                                                order by r collate \"C\")
                                from unnest(array['public', 'anon', 'authenticated', 'service_role']) r)
                        from pg_proc p where p.oid = to_regprocedure('$1')), '')"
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

# Rows of every table the path writes: menu_items spelled out (the facts the down must keep), the others as
# count + md5 of their rows (each row as jsonb text, sorted) (no column changes across M 1701, so to_jsonb compares across the down).
rows() {
  q "select 'm ' || coalesce(string_agg(concat_ws(':', id, center_id, kind, code, label, sort_order, is_active, created_at),
                                        ',' order by id), '')
            from public.menu_items"
  local t
  for t in visits orders credit_ledger credit_ledger_notes audit_events center_memberships idempotency_keys; do
    q "select '$t ' || count(*) || ' ' || md5(coalesce(string_agg(j, ',' order by j collate \"C\"), ''))
         from (select to_jsonb(x)::text as j from public.$t x) s"
  done
}

# --- 1. the 07-B state (F07B) ----------------------------------------------------------------------------------------
T2="reset to $V07B (07-B M5); none of the six 08-B functions exists"
out="$(supabase db reset --local --version "$V07B" 2>&1)" || fail "$T2" "supabase db reset --version $V07B failed: $out"
[ "$(n_fns)" = 0 ] || fail "$T2" "$(n_fns) of the six 08-B functions exist after reset to $V07B"
pass "$T2"

fingerprint > "$tmp/f07b"
fp_lines="$(wc -l < "$tmp/f07b")"
T3="F07B catalog fingerprint non-empty (ops_upsert_menu_item and queue_create_guest_visit present, no admin menu function)"
[ "$fp_lines" -gt 200 ] && grep -Eq '^fn (public\.)?ops_upsert_menu_item\(' "$tmp/f07b" \
  && grep -Eq '^fn (public\.)?queue_create_guest_visit\(' "$tmp/f07b" \
  && ! grep -Eq '^fn ((public\.)?admin_(add|rename|set|reorder)_menu_item|private\.menu_(label|center_check))' "$tmp/f07b" \
  || fail "$T3" "$fp_lines lines at $V07B"
pass "$T3"

# --- 2. up M 1701 ------------------------------------------------------------------------------------------------------
out="$(apply "$M8_UP")" || fail "08-B M 1701 applies (psql -1 -f)" "$out"
pass "08-B M 1701 applies (psql -1 -f)"
out="$(supabase migration repair --local --status applied "$V8" 2>&1)" || fail "migration repair marks $V8 applied" "$out"
pass "migration repair marks $V8 applied"

T6="the six 08-B functions exist; the four admin_*_menu_* are SECURITY DEFINER with EXECUTE for service_role only"
why=''
[ "$(n_fns)" = 6 ] || why="$why only $(n_fns) of 6 exist;"
for f in "${PUB_FNS[@]}"; do
  got="$(fn_attrs "$f")"
  [ "$got" = 'true | anon:false,authenticated:false,public:false,service_role:true' ] || why="$why $f='$got';"
done
[ -z "$why" ] || fail "$T6" "$why"
pass "$T6"

fingerprint > "$tmp/f08b"
T7="catalog change F07B -> F08B is exactly six added fn lines, the six 08-B functions (no table, column, view, policy or grant change)"
diff "$tmp/f07b" "$tmp/f08b" | grep '^[<>]' > "$tmp/d_up" || true
added_ok=1
[ "$(grep -c '^<' "$tmp/d_up" || true)" = 0 ] || added_ok=0
[ "$(grep -c '^>' "$tmp/d_up" || true)" = 6 ] || added_ok=0
[ "$(grep -Ec '^> fn ((public\.)?admin_(add_menu_item|rename_menu_item|set_menu_item_active|reorder_menu_items)\(|private\.menu_label\(|private\.menu_center_check\()' "$tmp/d_up" || true)" = 6 ] || added_ok=0
[ "$added_ok" = 1 ] || fail "$T7" "$(cut -c1-200 "$tmp/d_up" | head -n 10 | tr '\n' ' ')"
pass "$T7"

# --- 2b. data through the real functions (as owner) -------------------------------------------------------------------
CA=00000000-0000-4000-8000-000000007093
MEM=00000000-0000-4000-8000-000000067093
CEN=00000000-0000-4000-8000-0000000c7093
MSHIP=00000000-0000-4000-8000-00000000d793
OB=00000000-0000-4000-8000-00000000f793
H=8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b
T8="center admin, member, membership (opening balance 10) inserted as owner; menu seeded via ops_upsert_menu_item"
q "insert into auth.users (id, instance_id, aud, role, email, phone) values
     ('$CA',  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-7093@users.wellnesspass.invalid',  '919000007093'),
     ('$MEM', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-67093@users.wellnesspass.invalid', '919000067093');
   insert into public.profiles (id, display_name, phone_e164) values
     ('$CA',  'E2E Down8b Admin',  '+919000007093'),
     ('$MEM', 'E2E Down8b Member', '+919000067093');
   insert into public.centers (id, slug, name) values ('$CEN', 'e2e-down8b', 'E2E Down8b Center');
   insert into public.role_assignments (user_id, role, center_id) values ('$CA', 'center_admin', '$CEN');
   insert into public.center_memberships
     (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
      consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
   values ('$MSHIP', '$MEM', '$CEN', '+919000067093', 'E2E Down8b Member', 'active', now(),
           now(), '$CA', 'center_admin', 'r1-draft', '$CA');
   insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity)
   values ('$OB', '$MSHIP', '$MEM', '$CEN', 'opening_balance', 10);
   insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role)
   values ('$OB', '$MEM', '$CEN', 'E2E down8b paper register', '$CA', 'center_admin');
   select public.ops_upsert_menu_item('$CEN', 'tea_flavor', 'lemon', 'Lemon', 0, true);
   select public.ops_upsert_menu_item('$CEN', 'tea_flavor', 'ginger', 'Ginger', 1, true);
   select public.ops_upsert_menu_item('$CEN', 'tea_temperature', 'hot', 'Hot', 0, true);
   select public.ops_upsert_menu_item('$CEN', 'shake', 'vanilla', 'Vanilla', 0, true);" >/dev/null 2>"$tmp/err" \
  || fail "$T8" "$(cat "$tmp/err")"
[ "$(q "select count(*) from public.menu_items where center_id = '$CEN'")" = 4 ] || fail "$T8" "menu rows != 4"
pass "$T8"

# Add Mint (sort 2), rename Ginger -> Ginger Masala, deactivate Lemon, reorder tea_flavor [Lemon, Ginger, Mint] ->
# [Mint, Ginger, Lemon]; each call must answer ok. One DO block = one transaction.
T9="add, rename, deactivate, reorder through the 08-B functions as the center admin: each ok; exactly 4 menu.* audit rows (item_added, item_renamed, item_deactivated, reordered)"
q "do \$\$ declare r jsonb; v_lemon uuid; v_ginger uuid; v_mint uuid; begin
     select id into v_lemon from public.menu_items where center_id = '$CEN' and kind = 'tea_flavor' and code = 'lemon';
     select id into v_ginger from public.menu_items where center_id = '$CEN' and kind = 'tea_flavor' and code = 'ginger';
     r := public.admin_add_menu_item('$CA', gen_random_uuid(), '$H', '$CEN', 'tea_flavor', 'Mint');
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'add refused: %', r; end if;
     v_mint := (r->>'itemId')::uuid;
     r := public.admin_rename_menu_item('$CA', gen_random_uuid(), '$H', '$CEN', v_ginger, 'Ginger', 'Ginger Masala');
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'rename refused: %', r; end if;
     r := public.admin_set_menu_item_active('$CA', gen_random_uuid(), '$H', '$CEN', v_lemon, false);
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'deactivate refused: %', r; end if;
     r := public.admin_reorder_menu_items('$CA', gen_random_uuid(), '$H', '$CEN', 'tea_flavor',
                                          array[v_lemon, v_ginger, v_mint], array[v_mint, v_ginger, v_lemon]);
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'reorder refused: %', r; end if;
   end \$\$" >/dev/null 2>"$tmp/err" || fail "$T9" "$(cat "$tmp/err")"
got="$(q "select string_agg(action, ',' order by action collate \"C\") from public.audit_events
           where center_id = '$CEN' and action like 'menu.%'")"
[ "$got" = 'menu.item_added,menu.item_deactivated,menu.item_renamed,menu.reordered' ] || fail "$T9" "menu.* audit rows: '$got'"
got="$(q "select string_agg(code || '=' || label || '/' || sort_order || '/' || is_active, ',' order by sort_order, id)
            from public.menu_items where center_id = '$CEN' and kind = 'tea_flavor'")"
[ "$got" = 'mint=Mint/0/true,ginger=Ginger Masala/1/true,lemon=Lemon/2/false' ] || fail "$T9" "tea_flavor rows: '$got'"
pass "$T9"

# One member check-in naming the renamed item (member_check_in, 05 text), then a staff cancel without refund by the
# center admin, so no active visit is left for the re-created cron job.
T10="member check-in naming the renamed item: tea label snapshot 'Ginger Masala'; visit cancelled (no refund) by the center admin"
q "do \$\$ declare r jsonb; v uuid; v_ginger uuid; v_hot uuid; v_van uuid; begin
     select id into v_ginger from public.menu_items where center_id = '$CEN' and code = 'ginger';
     select id into v_hot from public.menu_items where center_id = '$CEN' and code = 'hot';
     select id into v_van from public.menu_items where center_id = '$CEN' and code = 'vanilla';
     r := public.member_check_in('$MEM', gen_random_uuid(), '$H', 'e2e-down8b', v_ginger, false, v_hot, v_van, null);
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'check-in refused: %', r; end if;
     v := (r->>'visitId')::uuid;
     r := public.queue_cancel_visit('$CA', gen_random_uuid(), '$H', v, 'E2E down8b no-show', false);
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'cancel refused: %', r; end if;
   end \$\$" >/dev/null 2>"$tmp/err" || fail "$T10" "$(cat "$tmp/err")"
got="$(q "select (select string_agg(v.status || '/' || v.end_reason, ',') from public.visits v where v.center_id = '$CEN')
              || ' ' || (select string_agg(o.kind || '=' || o.item_label, ',' order by o.kind) from public.orders o
                          where o.center_id = '$CEN')")"
[ "$got" = 'cancelled/staff_cancelled tea=Ginger Masala,shake=Vanilla' ] || fail "$T10" "got '$got'"
pass "$T10"

rows > "$tmp/rows_before"

# --- 3. down ---------------------------------------------------------------------------------------------------------
out="$(apply "$M8_DOWN")" || fail "apply down/$(basename "$M8_DOWN") (psql -1 -f)" "$out"
[ "$(n_fns)" = 0 ] || fail "apply down/$(basename "$M8_DOWN") (psql -1 -f)" "$(n_fns) of the six 08-B functions remain"
pass "apply down/$(basename "$M8_DOWN") (psql -1 -f); the six 08-B functions are gone"
fingerprint > "$tmp/f_down"
cmp -s "$tmp/f07b" "$tmp/f_down" || fail "after the down catalog = F07B (whole fingerprint)" "$(fp_diff "$tmp/f07b" "$tmp/f_down")"
pass "after the down catalog = F07B (whole fingerprint)"
rows > "$tmp/rows_after_down"
T13="after the down every menu_items row (codes, labels, sort_order, is_active), the 4 menu.* audit rows, the visit, its orders, ledger and keys unchanged"
cmp -s "$tmp/rows_before" "$tmp/rows_after_down" && grep -q ':ginger:Ginger Masala:1:t:' "$tmp/rows_after_down" \
  && [ "$(q "select count(*) from public.audit_events where center_id = '$CEN' and action like 'menu.%'")" = 4 ] \
  || fail "$T13" "rows differ: $(diff "$tmp/rows_before" "$tmp/rows_after_down" | cut -c1-300 | head -n 6 | tr '\n' ' ')"
pass "$T13"
T14="after the down ops_upsert_menu_item still works (a new shake item is written)"
got="$(q "select public.ops_upsert_menu_item('$CEN', 'shake', 'mango', 'Mango', 1, true) is not null" 2>"$tmp/err")" \
  || fail "$T14" "$(cat "$tmp/err")"
[ "$got" = t ] && [ "$(q "select count(*) from public.menu_items where center_id = '$CEN' and code = 'mango' and is_active")" = 1 ] \
  || fail "$T14" "ops_upsert_menu_item returned '$got'"
pass "$T14"

# --- 4. re-up over that data -------------------------------------------------------------------------------------------
T15="re-up M 1701 over the 08-B data (psql -1 -f): catalog = F08B and a new add works (5th menu.* audit row)"
out="$(apply "$M8_UP")" || fail "$T15" "$out"
fingerprint > "$tmp/f_reup"
cmp -s "$tmp/f08b" "$tmp/f_reup" || fail "$T15" "$(fp_diff "$tmp/f08b" "$tmp/f_reup")"
q "do \$\$ declare r jsonb; begin
     r := public.admin_add_menu_item('$CA', gen_random_uuid(), '$H', '$CEN', 'shake', 'Rose');
     if not coalesce((r->>'ok')::boolean, false) then raise exception 'add after re-up refused: %', r; end if;
   end \$\$" >/dev/null 2>"$tmp/err" || fail "$T15" "$(cat "$tmp/err")"
[ "$(q "select count(*) from public.audit_events where center_id = '$CEN' and action like 'menu.%'")" = 5 ] \
  || fail "$T15" "menu.* audit rows != 5 after the re-up add"
pass "$T15"

# --- 5. clean re-up at the M 1701 version, then a full reset -----------------------------------------------------------
out="$(supabase migration repair --local --status reverted "$V8" 2>&1)" || fail "migration repair marks $V8 reverted" "$out"
pass "migration repair marks $V8 reverted"
out="$(supabase db reset --local --version "$V8" 2>&1)" || fail "supabase db reset --version $V8 re-applies 08-B: catalog = F08B" "$out"
fingerprint > "$tmp/f_reset8"
cmp -s "$tmp/f08b" "$tmp/f_reset8" || fail "supabase db reset --version $V8 re-applies 08-B: catalog = F08B" "$(fp_diff "$tmp/f08b" "$tmp/f_reset8")"
pass "supabase db reset --version $V8 re-applies 08-B: catalog = F08B"
supabase db reset --local >/dev/null 2>&1 || fail "final full reset (all migrations): the six 08-B functions and ops_upsert_menu_item present" "supabase db reset failed"
[ "$(n_fns)" = 6 ] && [ "$(q "select to_regprocedure('$OPS_FN') is not null")" = t ] \
  || fail "final full reset (all migrations): the six 08-B functions and ops_upsert_menu_item present" "$(n_fns) of 6 after the full reset"
pass "final full reset (all migrations): the six 08-B functions and ops_upsert_menu_item present"

[ "$n" = "$PLAN" ] || { echo "not ok $((n + 1)) - 08b_down: TAP plan: ran $n tests, planned $PLAN"; echo "FAIL: plan mismatch"; exit 1; }
