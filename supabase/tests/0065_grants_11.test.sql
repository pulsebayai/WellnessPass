-- 11 grants (11-M2 20261224000002_queue_workflow; spec "Grants summary (11)", AC-26, D-24 helper queue_staff_names;
-- plan.md A4 / A5 / A6, AR-2 numbering, T-1 pin-by-name). Parts are appended by their own test: commits.
-- Part 1 (A4; spec Part 5 "new D-24 helper", Part 5 tv_board ACL restated as 06 M1, Part 6 staff_queue grants
-- restated):
--   private.queue_staff_names(): exactly one overload in private; language sql, STABLE, SECURITY DEFINER, proconfig
--     exactly {search_path=""}, set-returning with prorows 20, no argument, result exactly
--     TABLE(user_id uuid, display_name text) (no phone, member or role column); EXECUTE authenticated + service_role,
--     none for PUBLIC or anon (D-24: the security_invoker view staff_queue calls it as the caller);
--   public.tv_board(text): EXECUTE anon + service_role, none for PUBLIC or authenticated (06 M1 ACL, restated by M2);
--     language sql, STABLE, SECURITY DEFINER, search_path "" (unchanged attributes);
--   public definers callable by anon stay exactly {tv_board(text), tv_center(text), tv_settings()} (D-60 as amended
--     by 09; the spec's AC-26 text "{tv_board, tv_settings}" predates 09, architect AR-7);
--   no private function is EXECUTE for anon or PUBLIC (queue_staff_names included);
--   staff_queue: SELECT for authenticated and service_role only (no INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER;
--     anon nothing), security_invoker=true restated.
-- Part 2 (A5; spec M2 Part 5 new queue_start_order and queue_advance_order "same signature, attributes, grants";
--   AC-26; plan A5):
--   public.queue_start_order(uuid, uuid, text, uuid): exactly one overload in public; plpgsql, SECURITY DEFINER,
--     VOLATILE, returns jsonb, proconfig exactly {search_path=""}; EXECUTE service_role only (none for PUBLIC, anon,
--     authenticated);
--   public.queue_advance_order(uuid, uuid, text, uuid, public.order_state): still exactly one overload with the same
--     attributes and EXECUTE service_role only (the new body keeps the 05 ACL).
--   Red before 11-A5 (CI db): the three queue_start_order lines ('overloads=0' / 'missing').
--   Guards (ok before and after A5): the two queue_advance_order lines.
-- Part 3 (A6; spec M2 Part 5 new queue_take_over_order "Grants as start"; AC-26; plan A6):
--   public.queue_take_over_order(uuid, uuid, text, uuid, uuid): exactly one overload in public; plpgsql, SECURITY
--     DEFINER, VOLATILE, returns jsonb, proconfig exactly {search_path=""}; EXECUTE service_role only.
--   Red before 11-A6 (CI db): the three queue_take_over_order lines ('overloads=0' / 'missing').
-- Catalog reads only (no row is written); every line reports 'missing' instead of failing on a missing object, so
-- the file always runs to finish().
-- Red before 11-M2 Part 5 (A4, CI db): the three queue_staff_names lines ('missing' / 'overloads=0').
-- Guards (ok before and after A4): the tv_board ACL and attribute lines, the anon definer set, the private
-- anon/PUBLIC line, the staff_queue privilege and reloptions lines (M2 restates them; a create or replace without the
-- restatement would show here).
begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

-- helpers -----------------------------------------------------------------------------------------------------------
-- EXECUTE per role 'pub:… anon:… auth:… sr:…' for one signature, or 'missing' (0060 exec60)
create function pg_temp.exec65(p_sig text) returns text language sql stable as $$
  select case when to_regprocedure(p_sig) is null then 'missing'
    else format('pub:%s anon:%s auth:%s sr:%s',
                (select exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                                 where x.grantee = 0 and x.privilege_type = 'EXECUTE')
                   from pg_proc p where p.oid = to_regprocedure(p_sig))::text,
                has_function_privilege('anon', to_regprocedure(p_sig), 'EXECUTE')::text,
                has_function_privilege('authenticated', to_regprocedure(p_sig), 'EXECUTE')::text,
                has_function_privilege('service_role', to_regprocedure(p_sig), 'EXECUTE')::text) end $$;
-- attributes of one signature, or 'missing'
create function pg_temp.attr65(p_sig text) returns text language sql stable as $$
  select coalesce((
    select format('lang=%s secdef=%s vol=%s retset=%s rows=%s nargs=%s cfg=%s result=%s',
                  l.lanname, p.prosecdef::text, p.provolatile::text, p.proretset::text, p.prorows::int, p.pronargs,
                  coalesce(array_to_string(p.proconfig, ','), ''),
                  replace(pg_get_function_result(p.oid), 'public.', ''))
      from pg_proc p join pg_language l on l.oid = p.prolang
     where p.oid = to_regprocedure(p_sig)), 'missing') $$;
create function pg_temp.public_execute65(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE')
$$;

-- =====================================================================================================================
-- Part 1 — A4: queue_staff_names, tv_board ACL, anon surface, staff_queue grants (9)

-- private.queue_staff_names() (3) ------------------------------------------------------------------------------------
select is(
  format('overloads=%s sig=%s',
         (select count(*) from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname = 'queue_staff_names'),
         (to_regprocedure('private.queue_staff_names()') is not null)::text),
  'overloads=1 sig=true',
  '0065 AC-26: private.queue_staff_names has exactly one overload, with no argument');
select is(pg_temp.attr65('private.queue_staff_names()'),
  'lang=sql secdef=true vol=s retset=true rows=20 nargs=0 cfg=search_path="" result=TABLE(user_id uuid, display_name text)',
  '0065 AC-20/AC-26: queue_staff_names(): sql, SECURITY DEFINER, STABLE, set-returning rows 20, search_path '''', result exactly TABLE(user_id uuid, display_name text)');
select is(pg_temp.exec65('private.queue_staff_names()'),
  'pub:false anon:false auth:true sr:true',
  '0065 AC-26: queue_staff_names(): EXECUTE authenticated and service_role only (D-24; none for PUBLIC, anon)');

-- public.tv_board(text) (2; guards) ----------------------------------------------------------------------------------
select is(pg_temp.exec65('public.tv_board(text)'),
  'pub:false anon:true auth:false sr:true',
  '0065 AC-26: tv_board(text) EXECUTE anon and service_role only (06 M1 ACL restated by 11-M2; none for PUBLIC, authenticated)');
select is(pg_temp.attr65('public.tv_board(text)'),
  'lang=sql secdef=true vol=s retset=true rows=1000 nargs=1 cfg=search_path="" result=TABLE(token_no integer, kind order_kind, state order_state, queued_at timestamp with time zone, state_changed_at timestamp with time zone)',
  '0065 AC-21: tv_board(text) same signature and attributes (sql, SECURITY DEFINER, STABLE, search_path '''', same result columns)');

-- anon surface (2; guards) -------------------------------------------------------------------------------------------
select is(
  (select coalesce(array_agg(f.sig order by f.sig collate "C"), '{}')
     from (select format('%s.%s(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) as sig
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private') and p.prosecdef
              and has_function_privilege('anon', p.oid, 'EXECUTE')) f),
  array['public.tv_board(text)', 'public.tv_center(text)', 'public.tv_settings()']::text[],
  '0065 AC-26: definers (public, private) with anon EXECUTE stay exactly {tv_board(text), tv_center(text), tv_settings()} (D-60)');
select is(
  array(select p.oid::regprocedure::text from pg_proc p
         where p.pronamespace = 'private'::regnamespace
           and (has_function_privilege('anon', p.oid, 'EXECUTE') or pg_temp.public_execute65(p.oid))
         order by 1),
  '{}'::text[],
  '0065 AC-26: no private function (queue_staff_names included) is EXECUTE for anon or PUBLIC');

-- staff_queue grants and reloptions (2; guards) ----------------------------------------------------------------------
select is(
  (select string_agg(r || ':' || coalesce((select string_agg(x.priv, ',' order by x.priv)
                                             from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                                               'REFERENCES', 'TRIGGER']) as x(priv)
                                            where to_regclass('public.staff_queue') is not null
                                              and has_table_privilege(r, 'public.staff_queue', x.priv)), '-'),
                     ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role']) as r),
  'anon:- authenticated:SELECT service_role:SELECT',
  '0065 AC-26: staff_queue privileges restated (anon none; authenticated and service_role SELECT only)');
select ok(coalesce((select c.reloptions @> array['security_invoker=true'] from pg_class c
                     where c.oid = to_regclass('public.staff_queue')), false),
  '0065 AC-19: staff_queue keeps security_invoker=true (create or replace restates it)');

-- =====================================================================================================================
-- Part 2 — A5: queue_start_order grants and attributes; queue_advance_order keeps its ACL (5)

select is(
  format('overloads=%s sig=%s',
         (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'queue_start_order'),
         (to_regprocedure('public.queue_start_order(uuid, uuid, text, uuid)') is not null)::text),
  'overloads=1 sig=true',
  '0065 A5: public.queue_start_order has exactly one overload, (uuid, uuid, text, uuid)');
select is(pg_temp.attr65('public.queue_start_order(uuid, uuid, text, uuid)'),
  'lang=plpgsql secdef=true vol=v retset=false rows=0 nargs=4 cfg=search_path="" result=jsonb',
  '0065 A5: queue_start_order: plpgsql, SECURITY DEFINER, VOLATILE, returns jsonb, search_path ''''');
select is(pg_temp.exec65('public.queue_start_order(uuid, uuid, text, uuid)'),
  'pub:false anon:false auth:false sr:true',
  '0065 A5 AC-26: queue_start_order EXECUTE service_role only (none for PUBLIC, anon, authenticated)');
select is(
  format('overloads=%s %s',
         (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'queue_advance_order'),
         pg_temp.attr65('public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)')),
  'overloads=1 lang=plpgsql secdef=true vol=v retset=false rows=0 nargs=5 cfg=search_path="" result=jsonb',
  '0065 A5 guard: queue_advance_order keeps one overload and its attributes (new body, same signature)');
select is(pg_temp.exec65('public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)'),
  'pub:false anon:false auth:false sr:true',
  '0065 A5 guard AC-26: queue_advance_order EXECUTE service_role only (ACL kept)');

-- =====================================================================================================================
-- Part 3 — A6: queue_take_over_order grants and attributes (3)

select is(
  format('overloads=%s sig=%s',
         (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'queue_take_over_order'),
         (to_regprocedure('public.queue_take_over_order(uuid, uuid, text, uuid, uuid)') is not null)::text),
  'overloads=1 sig=true',
  '0065 A6: public.queue_take_over_order has exactly one overload, (uuid, uuid, text, uuid, uuid)');
select is(pg_temp.attr65('public.queue_take_over_order(uuid, uuid, text, uuid, uuid)'),
  'lang=plpgsql secdef=true vol=v retset=false rows=0 nargs=5 cfg=search_path="" result=jsonb',
  '0065 A6: queue_take_over_order: plpgsql, SECURITY DEFINER, VOLATILE, returns jsonb, search_path ''''');
select is(pg_temp.exec65('public.queue_take_over_order(uuid, uuid, text, uuid, uuid)'),
  'pub:false anon:false auth:false sr:true',
  '0065 A6 AC-26: queue_take_over_order EXECUTE service_role only (none for PUBLIC, anon, authenticated)');

select * from finish();
rollback;
