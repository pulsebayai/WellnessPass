-- 08-B grants and catalog pins (M 1701, D-66), grown per step (plan-08b P-B1, P-B2):
--   part B2 (this part): AC-B17 for the two private helpers of SQL §1–§2 (R-T1, R-T2) —
--     * private.menu_label(text): exactly one overload in private, language sql, SECURITY INVOKER (prosecdef false),
--       IMMUTABLE (provolatile 'i'), proconfig exactly {search_path=""}, returns text, arguments (p_label text),
--       EXECUTE service_role only (none for PUBLIC, anon, authenticated);
--     * private.menu_center_check(uuid, text, uuid): the same with STABLE (provolatile 's'), arguments
--       (p_actor uuid, p_gate text, p_center_id uuid);
--     * restated 08-B lines (spec Test strategy §3 row B17; 0009 l.94–100 / 0028 / 0037 and 0009 l.77–83 pin the same
--       sets and stay unedited): the authenticated private EXECUTE set is still exactly the 10 D-24 names; anon's
--       definer set is exactly {tv_board(text), tv_center(text), tv_settings()} (09 value swap, owner-approved).
--   part B3 (appended): AC-B17 for the four public definer functions of SQL §3–§6 (one overload each, plpgsql,
--     SECURITY DEFINER, proconfig exactly {search_path=""}, returns jsonb, argument names exact, EXECUTE service_role
--     only); lock text pins (R-T8: rename / set_active / reorder bodies hold 'for no key update', no body holds another
--     'for update', all four take advisory class 8, none class 4); AC-B16 (DELETE/TRUNCATE on menu_items still raise;
--     table privileges, policy, index, column, trigger and constraint counts unchanged). B3 changes no assertion of
--     part B2 (only this header and the plan count).
-- Privileges are read from the catalog (aclexplode of proacl) through to_regprocedure, so a missing object is one
-- not-ok line ('missing' / overloads=0), never a file abort. Local-stack ACLs only (hosted default privileges: nightly
-- drift check). Writes nothing, except the B3 AC-B16 line: one throwaway center "E2E M55 C" (slug e2e-m55-c) with one
-- menu item, inside the test transaction (rolled back).
-- Red before B2 (M 1701 absent; CI db): the two helper lines (have 'overloads=0 … missing …').
-- Red before B3 (SQL §3–§6 absent; CI db; part B2 green): the four function lines (have 'overloads=0 lang=missing …
--   execute={missing}') and the four lock lines (have 'missing').
-- Green on arrival (listed, not red evidence): the two restated set lines. They turn red only if a helper is created
-- without `revoke execute … from public` (a new function is PUBLIC-executable by default, so authenticated would gain
-- it; 0009 l.110–114 would fail too). The three AC-B16 lines (B3 never touches menu_items as an object; they turn
-- red only if it does).
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

-- EXECUTE grantees of a function among PUBLIC, anon, authenticated, service_role (sorted), or 'missing'
create function pg_temp.exec55(p_sig text) returns text language sql stable as $$
  select case when to_regprocedure(p_sig) is null then 'missing'
              else coalesce((
                select string_agg(g, ',' order by g collate "C")
                  from (select distinct case when x.grantee = 0 then 'PUBLIC' else r.rolname::text end as g
                          from pg_proc p
                         cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                          left join pg_roles r on r.oid = x.grantee
                         where p.oid = to_regprocedure(p_sig) and x.privilege_type = 'EXECUTE'
                           and (x.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))) q), '')
         end $$;
-- one catalog line for a private helper: overload count by name, then the attributes of the exact signature
create function pg_temp.helper55(p_name text, p_sig text) returns text language sql stable as $$
  select format('overloads=%s lang=%s definer=%s volatility=%s config=%s returns=%s args=(%s) execute={%s}',
                (select count(*) from pg_proc p
                  where p.pronamespace = 'private'::regnamespace and p.proname = p_name),
                coalesce((select l.lanname::text from pg_proc p join pg_language l on l.oid = p.prolang
                           where p.oid = to_regprocedure(p_sig)), 'missing'),
                coalesce((select p.prosecdef::text from pg_proc p where p.oid = to_regprocedure(p_sig)), 'missing'),
                coalesce((select p.provolatile::text from pg_proc p where p.oid = to_regprocedure(p_sig)), 'missing'),
                coalesce((select p.proconfig::text from pg_proc p where p.oid = to_regprocedure(p_sig)), 'missing'),
                coalesce((select format_type(p.prorettype, null) from pg_proc p where p.oid = to_regprocedure(p_sig)),
                         'missing'),
                coalesce((select pg_get_function_arguments(p.oid) from pg_proc p where p.oid = to_regprocedure(p_sig)),
                         'missing'),
                pg_temp.exec55(p_sig)) $$;

-- =====================================================================================================================
-- part B2: the two private helpers (2) ---------------------------------------------------------------------------
select is(pg_temp.helper55('menu_label', 'private.menu_label(text)'),
  'overloads=1 lang=sql definer=false volatility=i config={"search_path=\"\""} returns=text args=(p_label text) execute={service_role}',
  '0055: private.menu_label: one overload, sql, SECURITY INVOKER, IMMUTABLE, search_path '''', EXECUTE service_role only');
select is(pg_temp.helper55('menu_center_check', 'private.menu_center_check(uuid, text, uuid)'),
  'overloads=1 lang=sql definer=false volatility=s config={"search_path=\"\""} returns=text args=(p_actor uuid, p_gate text, p_center_id uuid) execute={service_role}',
  '0055: private.menu_center_check: one overload, sql, SECURITY INVOKER, STABLE, search_path '''', EXECUTE service_role only');

-- part B2: restated sets (2, green on arrival) ---------------------------------------------------------------------
select is(
  array(select distinct p.proname::text from pg_proc p
         where p.pronamespace = 'private'::regnamespace and has_function_privilege('authenticated', p.oid, 'EXECUTE')
         order by 1),
  array['can_reset_pin', 'has_center_role', 'is_platform_admin', 'my_center_ids', 'my_member_center_ids',
        'pin_change_pending', 'queue_member_name', 'queue_staff_names', 'queue_visit_extras', 'visible_profile_ids',
        'visit_refunded'],
  '0055: authenticated private EXECUTE set unchanged by 08-B (the 10 D-24 names; no menu helper) + 11 queue_staff_names (E-8)');
select is(
  (select coalesce(array_agg(f.sig order by f.sig collate "C"), '{}')
     from (select format('public.%s(%s)', p.proname, oidvectortypes(p.proargtypes)) as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prosecdef
              and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
              and has_function_privilege('anon', p.oid, 'EXECUTE')) f),
  array['public.tv_board(text)', 'public.tv_center(text)', 'public.tv_settings()']::text[],
  '0055: public definers with anon EXECUTE exactly {public.tv_board(text), public.tv_center(text), public.tv_settings()} (08-B line, 09 value)');

-- =====================================================================================================================
-- part B3: the four public definer functions (AC-B17) (4) ------------------------------------------------------------
-- one catalog line per function: overload count by name in public, then the attributes of the exact signature
-- (types schema-qualified in the signature, so the line does not depend on search_path); argument names exactly as
-- SQL §3–§6 (console-admin calls by name)
create function pg_temp.fn55(p_name text, p_sig text) returns text language sql stable as $$
  select format('overloads=%s lang=%s definer=%s config=%s returns=%s argnames=%s execute={%s}',
                (select count(*) from pg_proc p
                  where p.pronamespace = 'public'::regnamespace and p.proname = p_name),
                coalesce((select l.lanname::text from pg_proc p join pg_language l on l.oid = p.prolang
                           where p.oid = to_regprocedure(p_sig)), 'missing'),
                coalesce((select p.prosecdef::text from pg_proc p where p.oid = to_regprocedure(p_sig)), 'missing'),
                coalesce((select p.proconfig::text from pg_proc p where p.oid = to_regprocedure(p_sig)), 'missing'),
                coalesce((select p.prorettype::regtype::text from pg_proc p where p.oid = to_regprocedure(p_sig)), 'missing'),
                coalesce((select p.proargnames::text from pg_proc p where p.oid = to_regprocedure(p_sig)), 'missing'),
                pg_temp.exec55(p_sig)) $$;
select is(pg_temp.fn55(x.name, x.sig),
          format('overloads=1 lang=plpgsql definer=true config={"search_path=\"\""} returns=jsonb argnames=%s execute={service_role}', x.args),
          format('0055 AC-B17: %s: one overload, plpgsql, SECURITY DEFINER, search_path '''', returns jsonb, argument names %s, EXECUTE service_role only (none for PUBLIC, anon, authenticated)', x.sig, x.args))
  from (values
    (1, 'admin_add_menu_item', 'public.admin_add_menu_item(uuid, uuid, text, uuid, public.menu_item_kind, text)',
        '{p_actor,p_request_id,p_request_hash,p_center_id,p_kind,p_label}'),
    (2, 'admin_rename_menu_item', 'public.admin_rename_menu_item(uuid, uuid, text, uuid, uuid, text, text)',
        '{p_actor,p_request_id,p_request_hash,p_center_id,p_item_id,p_expected_label,p_label}'),
    (3, 'admin_set_menu_item_active', 'public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean)',
        '{p_actor,p_request_id,p_request_hash,p_center_id,p_item_id,p_active}'),
    (4, 'admin_reorder_menu_items', 'public.admin_reorder_menu_items(uuid, uuid, text, uuid, public.menu_item_kind, uuid[], uuid[])',
        '{p_actor,p_request_id,p_request_hash,p_center_id,p_kind,p_expected_ids,p_item_ids}')
  ) as x(i, name, sig, args)
 order by x.i;

-- part B3: lock text pins (NFR-1, spec Risk 2, R-T8) (4) -------------------------------------------------------------
-- per body (lower case): row lock 'for no key update' present; no 'for update' other than 'for no key update' (a plain
-- FOR UPDATE would block the FOR KEY SHARE that check-in and guest order inserts take on menu rows); the menu advisory
-- class 8 taken; the token class 4 never taken. add takes no row lock (center FOR SHARE + class 8 only, SQL §3).
create function pg_temp.lock55(p_sig text) returns text language sql stable as $$
  select coalesce((
    select format('nokey=%s bare_for_update=%s class8=%s class4=%s',
                  (q.b ~ 'for\s+no\s+key\s+update')::text,
                  (regexp_replace(q.b, 'for\s+no\s+key\s+update', '', 'g') ~ 'for\s+update')::text,
                  (q.b ~ 'pg_advisory_xact_lock\s*\(\s*8\s*,')::text,
                  (q.b ~ 'pg_advisory_xact_lock\s*\(\s*4\s*,')::text)
      from (select lower(p.prosrc) as b from pg_proc p where p.oid = to_regprocedure(p_sig)) q), 'missing') $$;
select is(pg_temp.lock55(x.sig), x.want, format('0055 lock text (R-T8): %s → %s', x.sig, x.want))
  from (values
    (1, 'public.admin_add_menu_item(uuid, uuid, text, uuid, public.menu_item_kind, text)',
        'nokey=false bare_for_update=false class8=true class4=false'),
    (2, 'public.admin_rename_menu_item(uuid, uuid, text, uuid, uuid, text, text)',
        'nokey=true bare_for_update=false class8=true class4=false'),
    (3, 'public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean)',
        'nokey=true bare_for_update=false class8=true class4=false'),
    (4, 'public.admin_reorder_menu_items(uuid, uuid, text, uuid, public.menu_item_kind, uuid[], uuid[])',
        'nokey=true bare_for_update=false class8=true class4=false')
  ) as x(i, sig, want)
 order by x.i;

-- part B3: AC-B16 never deleted; menu_items untouched as an object (3, green on arrival) ------------------------------
-- DELETE (of a row that exists: a throwaway center "E2E M55 C" with one item, so the row trigger fires) and TRUNCATE
-- … CASCADE (the 0024 form; orders reference menu_items) as the owner, each in its own subtransaction → the raised
-- sqlstate (history_immutable: 42501), plus the row count after, so the line cannot pass on an empty table
create function pg_temp.del55() returns text language plpgsql as $$
declare v_del text := 'no error'; v_tr text := 'no error'; v_c uuid := md5('e2e-m55-center')::uuid;
begin
  insert into public.centers (id, slug, name, location, timezone, is_active)
  values (v_c, 'e2e-m55-c', 'E2E M55 C', 'E2E M55 Street', 'Asia/Kolkata', true);
  insert into public.menu_items (center_id, kind, code, label, sort_order, is_active)
  values (v_c, 'tea_flavor', 'e2e-m55-ginger', 'Ginger', 0, true);
  begin
    delete from public.menu_items where center_id = v_c;
  exception when others then v_del := sqlstate;
  end;
  begin
    truncate public.menu_items cascade;
  exception when others then v_tr := sqlstate;
  end;
  return format('delete=%s truncate=%s rows=%s', v_del, v_tr,
                (select count(*) from public.menu_items where center_id = v_c));
end $$;
select is(pg_temp.del55(), 'delete=42501 truncate=42501 rows=1',
  '0055 AC-B16: DELETE and TRUNCATE on menu_items still raise 42501 for the owner (append-only triggers unchanged); the row stays');
select is(
  (select string_agg(format('%s:%s', r, coalesce((select string_agg(pr, ',' order by pr)
                                                   from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                                                     'REFERENCES', 'TRIGGER']) pr
                                                  where has_table_privilege(r, 'public.menu_items', pr)), '-')), ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role']) r),
  'anon:- authenticated:SELECT service_role:SELECT',
  '0055 AC-B16: menu_items table privileges unchanged (anon none; authenticated and service_role SELECT only)');
select is(
  format('policies=%s indexes=%s columns=%s triggers=%s constraints=%s',
         (select count(*) from pg_policy where polrelid = 'public.menu_items'::regclass),
         (select count(*) from pg_index where indrelid = 'public.menu_items'::regclass),
         (select count(*) from pg_attribute where attrelid = 'public.menu_items'::regclass and attnum > 0 and not attisdropped),
         (select count(*) from pg_trigger where tgrelid = 'public.menu_items'::regclass and not tgisinternal),
         (select count(*) from pg_constraint where conrelid = 'public.menu_items'::regclass)),
  'policies=1 indexes=4 columns=9 triggers=3 constraints=7',
  '0055 AC-B16: M 1701 adds no policy, index, column, trigger or constraint on menu_items (07-B counts)');

select * from finish();
rollback;
