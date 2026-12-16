-- 08-B grants and catalog pins (M 1701, D-66), grown per step (plan-08b P-B1, P-B2):
--   part B2 (this part): AC-B17 for the two private helpers of SQL §1–§2 (R-T1, R-T2) —
--     * private.menu_label(text): exactly one overload in private, language sql, SECURITY INVOKER (prosecdef false),
--       IMMUTABLE (provolatile 'i'), proconfig exactly {search_path=""}, returns text, arguments (p_label text),
--       EXECUTE service_role only (none for PUBLIC, anon, authenticated);
--     * private.menu_center_check(uuid, text, uuid): the same with STABLE (provolatile 's'), arguments
--       (p_actor uuid, p_gate text, p_center_id uuid);
--     * restated 08-B lines (spec Test strategy §3 row B17; 0009 l.94–100 / 0028 / 0037 and 0009 l.77–83 pin the same
--       sets and stay unedited): the authenticated private EXECUTE set is still exactly the 10 D-24 names; anon's
--       definer set is still exactly {tv_board(text), tv_settings()}.
--   part B3 (appended later): the four public definer functions, lock text pins (R-T8), AC-B16. B3 changes no line of
--     part B2.
-- Privileges are read from the catalog (aclexplode of proacl) through to_regprocedure, so a missing object is one
-- not-ok line ('missing' / overloads=0), never a file abort. Local-stack ACLs only (hosted default privileges: nightly
-- drift check). Writes nothing.
-- Red before B2 (M 1701 absent; CI db): the two helper lines (have 'overloads=0 … missing …').
-- Green on arrival (listed, not red evidence): the two restated set lines. They turn red only if a helper is created
-- without `revoke execute … from public` (a new function is PUBLIC-executable by default, so authenticated would gain
-- it; 0009 l.110–114 would fail too).
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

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
        'pin_change_pending', 'queue_member_name', 'queue_visit_extras', 'visible_profile_ids', 'visit_refunded'],
  '0055: authenticated private EXECUTE set unchanged by 08-B (still the 10 D-24 names; no menu helper)');
select is(
  (select coalesce(array_agg(f.sig order by f.sig collate "C"), '{}')
     from (select format('public.%s(%s)', p.proname, oidvectortypes(p.proargtypes)) as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prosecdef
              and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
              and has_function_privilege('anon', p.oid, 'EXECUTE')) f),
  array['public.tv_board(text)', 'public.tv_settings()']::text[],
  '0055: public definers with anon EXECUTE still exactly {public.tv_board(text), public.tv_settings()} (08-B line)');

select * from finish();
rollback;
