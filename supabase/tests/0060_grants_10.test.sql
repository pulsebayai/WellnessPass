-- 10 step S3 (10-M2 20261222000002_shake_ice_orders, Parts 2–6 grants and signatures; D-68): AC-14.
-- Spec: "Data model changes" M2 Part 4 / Part 5 (drop the 09 signature, create with a trailing p_ice_id uuid default
-- null; revoke EXECUTE from public, anon, authenticated; grant service_role), Parts 2–3 (trigger functions: revoke
-- EXECUTE from public, anon, authenticated, service_role), Part 6 (admin_set_menu_item_active: same signature, grants
-- re-stated), "Grants summary after M2"; AC-14; Test strategy §1 row AC-14; plan.md S3 and rule T-1 (no copy of the
-- anon definer set here: it stays pinned only in 0009 / 0055; absence checks only for 10's own signatures).
-- Expected:
--   public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid) and
--   public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid): exactly one overload each,
--   plpgsql, SECURITY DEFINER, VOLATILE, search_path "", returns jsonb, last argument p_ice_id with default null
--   (pronargdefaults = 1), EXECUTE service_role only (none for PUBLIC, anon, authenticated); the 9- / 8-argument 09
--   signatures no longer exist. private.orders_before_insert() / orders_before_update(): trigger functions, security
--   invoker, search_path "", no EXECUTE for PUBLIC, anon, authenticated or service_role.
--   public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean): unchanged signature and attributes,
--   EXECUTE service_role only.
-- Catalog reads only (no row is written); every line is a text comparison that reports 'missing' instead of failing
-- on a missing object, so the file always runs to finish().
-- Red before 10-M2 (CI db): both new-signature attribute lines and both EXECUTE lines ('missing'); both "old signature
-- gone" lines (the 09 signatures still exist); both overload lines (sig10=false / sig9=false). Guards (ok before and
-- after): the two trigger-function lines and the admin_set_menu_item_active line.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

-- helpers -----------------------------------------------------------------------------------------------------------
-- 'lang=… secdef=… vol=… ret=… nargs=… ndefaults=… last=… default=… cfg=…' for one signature, or 'missing'
create function pg_temp.attr60(p_sig text) returns text language sql stable as $$
  select coalesce((
    select format('lang=%s secdef=%s vol=%s ret=%s nargs=%s ndefaults=%s last=%s default=%s cfg=%s',
                  l.lanname, p.prosecdef::text, p.provolatile::text, format_type(p.prorettype, null), p.pronargs,
                  p.pronargdefaults, p.proargnames[array_upper(p.proargnames, 1)],
                  coalesce(pg_get_expr(p.proargdefaults, 0), 'none'), coalesce(array_to_string(p.proconfig, ','), ''))
      from pg_proc p join pg_language l on l.oid = p.prolang
     where p.oid = to_regprocedure(p_sig)), 'missing') $$;
-- EXECUTE per role 'pub:… anon:… auth:… sr:…' for one signature, or 'missing'
create function pg_temp.exec60(p_sig text) returns text language sql stable as $$
  select case when to_regprocedure(p_sig) is null then 'missing'
    else format('pub:%s anon:%s auth:%s sr:%s',
                (select exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                                 where x.grantee = 0 and x.privilege_type = 'EXECUTE')
                   from pg_proc p where p.oid = to_regprocedure(p_sig))::text,
                has_function_privilege('anon', to_regprocedure(p_sig), 'EXECUTE')::text,
                has_function_privilege('authenticated', to_regprocedure(p_sig), 'EXECUTE')::text,
                has_function_privilege('service_role', to_regprocedure(p_sig), 'EXECUTE')::text) end $$;

-- public.member_check_in (4) ---------------------------------------------------------------------------------------
select is(
  format('overloads=%s sig10=%s',
         (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'member_check_in'),
         (to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)')
            is not null)::text),
  'overloads=1 sig10=true',
  '0060 AC-14: public.member_check_in has exactly one overload, the 10-argument signature');
select is(pg_temp.attr60('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)'),
  'lang=plpgsql secdef=true vol=v ret=jsonb nargs=10 ndefaults=1 last=p_ice_id default=NULL::uuid cfg=search_path=""',
  '0060 AC-14: member_check_in(…, integer, uuid): plpgsql, SECURITY DEFINER, VOLATILE, jsonb, last argument p_ice_id default null, search_path ''''');
select is(pg_temp.exec60('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)'),
  'pub:false anon:false auth:false sr:true',
  '0060 AC-14: member_check_in(…, integer, uuid): EXECUTE service_role only (none for PUBLIC, anon, authenticated)');
select is(
  (to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer)') is null)::text,
  'true',
  '0060 AC-14: the 09 signature member_check_in(…, integer) no longer exists (drop + create, no overload)');

-- public.queue_create_guest_visit (4) --------------------------------------------------------------------------------
select is(
  format('overloads=%s sig9=%s',
         (select count(*) from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname = 'queue_create_guest_visit'),
         (to_regprocedure('public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)')
            is not null)::text),
  'overloads=1 sig9=true',
  '0060 AC-14: public.queue_create_guest_visit has exactly one overload, the 9-argument signature');
select is(pg_temp.attr60('public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)'),
  'lang=plpgsql secdef=true vol=v ret=jsonb nargs=9 ndefaults=1 last=p_ice_id default=NULL::uuid cfg=search_path=""',
  '0060 AC-14: queue_create_guest_visit(…, uuid, uuid): plpgsql, SECURITY DEFINER, VOLATILE, jsonb, last argument p_ice_id default null, search_path ''''');
select is(pg_temp.exec60('public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)'),
  'pub:false anon:false auth:false sr:true',
  '0060 AC-14: queue_create_guest_visit(…, uuid, uuid): EXECUTE service_role only (none for PUBLIC, anon, authenticated)');
select is(
  (to_regprocedure('public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid)') is null)::text,
  'true',
  '0060 AC-14: the 09 signature queue_create_guest_visit(…, uuid) (8 arguments) no longer exists');

-- trigger functions (2) ----------------------------------------------------------------------------------------------
select is(
  format('%s %s', pg_temp.exec60(x.sig),
         coalesce((select format('ret=%s secdef=%s cfg=%s', format_type(p.prorettype, null), p.prosecdef::text,
                                 coalesce(array_to_string(p.proconfig, ','), ''))
                     from pg_proc p where p.oid = to_regprocedure(x.sig)), 'missing')),
  'pub:false anon:false auth:false sr:false ret=trigger secdef=false cfg=search_path=""',
  format('guard 0060 AC-14: %s — trigger function, security invoker, search_path '''', EXECUTE for nobody', x.sig))
  from (values (1, 'private.orders_before_insert()'), (2, 'private.orders_before_update()')) as x(i, sig)
 order by x.i;

-- public.admin_set_menu_item_active (1) ------------------------------------------------------------------------------
select is(
  format('%s %s', pg_temp.exec60('public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean)'),
         pg_temp.attr60('public.admin_set_menu_item_active(uuid, uuid, text, uuid, uuid, boolean)')),
  'pub:false anon:false auth:false sr:true lang=plpgsql secdef=true vol=v ret=jsonb nargs=6 ndefaults=0 last=p_active default=none cfg=search_path=""',
  'guard 0060 AC-14: admin_set_menu_item_active keeps its signature, attributes and EXECUTE service_role only');

select * from finish();
rollback;
