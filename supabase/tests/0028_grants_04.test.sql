-- 04 grants (AC-14, D-14, A-37). Spec: Data model → M1 grants table, M1 types, M1 triggers; Test strategy §1 row 14.
-- Built up across steps:
--   A3 (this part): table privileges exact for anon / authenticated / service_role on menu_items, visits, orders;
--     type USAGE; trigger functions without client EXECUTE; 0 new sequences (guard).
--   A4: private.visits_check_complete (trigger function) no client EXECUTE.
--   A5: my_visits + ledger_history (re-stated) table privileges.
--   A6/A7: private.service_day, ops_upsert_menu_item, member_check_in EXECUTE service_role only; private
--     authenticated EXECUTE set unchanged (0009 stays green).
-- Runs as the migration owner (postgres). No fixture rows needed.
-- Red before A3: no case aborts (every check resolves names with to_regclass / to_regtype / to_regprocedure or
-- pgTAP's own lookup), so the file reports: table_privs_are not ok ×9 ("Table public.<t> does not exist"), type
-- USAGE not ok ×8, trigger functions not ok ×5; the sequence guards are ok already (nothing exists yet).
-- Red before A4 (A4 part, appended at the end): private.visits_check_complete() missing → not ok ×2; the
-- credit_ledger_reserved_types EXECUTE check is a guard (03 already revokes it; create or replace keeps the ACL).
-- Red before A5 (A5 part, appended at the end): my_visits missing → table_privs_are not ok ×3; the three
-- ledger_history checks are guards (03 grants; the A5 create or replace must keep them exact).
-- Red before A6 (A6 part, appended at the end; no case aborts, names resolve with to_regprocedure): both M2
-- functions missing (42883 class: to_regprocedure is null) → not ok for every EXECUTE, PUBLIC, return-type,
-- argument-name and attribute case (16); the private authenticated EXECUTE set case is a guard (ok already;
-- service_day must not join it).
-- Red before A7 (A7 part, appended at the end; no case aborts): public.member_check_in missing (to_regprocedure is
-- null) → not ok for its EXECUTE, PUBLIC, return-type, argument-name, attribute and overload cases (8).
begin;
create extension if not exists pgtap with schema extensions;
select plan(58);

create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE')
$$;

-- table privileges, exact (9): 3 tables × anon / authenticated / service_role (D-14: revoke all incl. TRUNCATE,
-- TRIGGER, REFERENCES; writes only in definer functions) ---------------------------------------------------------
select table_privs_are('public', t, 'anon', '{}'::text[], format('anon holds nothing on %s', t))
  from unnest(array['visits', 'orders', 'menu_items']) with ordinality as x(t, i)
 order by i;
select table_privs_are('public', t, 'authenticated', array['SELECT'], format('authenticated holds SELECT only on %s', t))
  from unnest(array['visits', 'orders', 'menu_items']) with ordinality as x(t, i)
 order by i;
select table_privs_are('public', t, 'service_role', array['SELECT'],
    format('service_role holds SELECT only on %s (writes only in definer functions)', t))
  from unnest(array['visits', 'orders', 'menu_items']) with ordinality as x(t, i)
 order by i;

-- type USAGE (8): the four 04 enums for authenticated and service_role ------------------------------------------
select ok(to_regtype(ty) is not null and has_type_privilege(r, to_regtype(ty), 'USAGE'), format('%s has USAGE on %s', r, ty))
  from unnest(array['public.menu_item_kind', 'public.order_kind', 'public.order_state', 'public.visit_status'])
       with ordinality as a(ty, ti)
 cross join unnest(array['authenticated', 'service_role']) with ordinality as b(r, ri)
 order by ti, ri;

-- trigger functions (5): exist; no EXECUTE for PUBLIC, anon, authenticated; security invoker, search_path '' -----
select ok(
  to_regprocedure(f) is not null
  and not pg_temp.public_execute(to_regprocedure(f))
  and not has_function_privilege('anon', to_regprocedure(f), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE'),
  format('%s exists; no EXECUTE for PUBLIC, anon, authenticated', f))
  from unnest(array['private.menu_items_before_update()', 'private.visits_before_update()',
                    'private.orders_before_insert()', 'private.orders_before_update()']) with ordinality as x(f, i)
 order by i;
select is(
  array(select p.proname::text from pg_proc p
         where p.pronamespace = 'private'::regnamespace
           and p.proname in ('menu_items_before_update', 'visits_before_update', 'orders_before_insert', 'orders_before_update')
           and not p.prosecdef and coalesce(p.proconfig @> array['search_path=""'], false)
           and p.prorettype = 'trigger'::regtype
         order by p.proname::text collate "C"),
  array['menu_items_before_update', 'orders_before_insert', 'orders_before_update', 'visits_before_update'],
  'the 4 new trigger functions return trigger, are SECURITY INVOKER and set search_path ''''');

-- 0 new sequences (2): uuid keys, tokens computed (spec Data model), so A-37 has nothing to revoke ----------------
select is_empty($$
  select s.relname from pg_class s
    join pg_depend d on d.classid = 'pg_class'::regclass and d.objid = s.oid and d.refclassid = 'pg_class'::regclass
    join pg_class t on t.oid = d.refobjid
   where s.relkind = 'S'
     and t.relnamespace = 'public'::regnamespace
     and t.relname in ('menu_items', 'visits', 'orders')
$$, 'no sequence belongs to menu_items, visits or orders');
select is(
  array(select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where c.relkind = 'S' and n.nspname in ('public', 'private')
         order by (n.nspname || '.' || c.relname) collate "C"),
  array['public.audit_events_id_seq'],
  'guard: the only sequence in public/private is still the 02 audit_events_id_seq (04 adds none)');

-- A4 (3): the deferred check's trigger function and the replaced reserved-types function ------------------------
select ok(
  to_regprocedure('private.visits_check_complete()') is not null
  and not pg_temp.public_execute(to_regprocedure('private.visits_check_complete()'))
  and not has_function_privilege('anon', to_regprocedure('private.visits_check_complete()'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('private.visits_check_complete()'), 'EXECUTE'),
  'private.visits_check_complete() exists; no EXECUTE for PUBLIC, anon, authenticated');
select is(
  (select format('returns=%s secdef=%s search_path_empty=%s', p.prorettype::regtype, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false))
     from pg_proc p where p.oid = to_regprocedure('private.visits_check_complete()')),
  'returns=trigger secdef=f search_path_empty=t',
  'private.visits_check_complete() returns trigger, is SECURITY INVOKER and sets search_path ''''');
select ok(
  to_regprocedure('private.credit_ledger_reserved_types()') is not null
  and not pg_temp.public_execute(to_regprocedure('private.credit_ledger_reserved_types()'))
  and not has_function_privilege('anon', to_regprocedure('private.credit_ledger_reserved_types()'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('private.credit_ledger_reserved_types()'), 'EXECUTE'),
  'guard: private.credit_ledger_reserved_types() (create or replace in A4) still has no EXECUTE for PUBLIC, anon, authenticated');

-- A5 (6): member views my_visits (new) and ledger_history (re-stated), spec M1 grants: anon nothing,
-- authenticated and service_role SELECT only ------------------------------------------------------------------
select table_privs_are('public', v, r, case when r = 'anon' then '{}'::text[] else array['SELECT'] end,
    format('%s holds %s on %s', r, case when r = 'anon' then 'nothing' else 'SELECT only' end, v))
  from unnest(array['my_visits', 'ledger_history']) with ordinality as a(v, vi)
 cross join unnest(array['anon', 'authenticated', 'service_role']) with ordinality as b(r, ri)
 order by vi, ri;

-- A6 (17): M2 part 1 (spec M2 functions; plan Migrations M2 row, N-1). EXECUTE service_role only (AC-14);
-- signatures exactly as the plan (PostgREST/RPC callers name the arguments, so the names are checked too) --------
create temp table g28_fn (i int primary key, sig text not null, returns text not null, args text not null);
insert into pg_temp.g28_fn values
  (1, 'private.service_day(text, timestamp with time zone)', 'date', '{p_timezone,p_at}'),
  (2, 'public.ops_upsert_menu_item(uuid, public.menu_item_kind, text, text, integer, boolean)', 'uuid',
      '{p_center_id,p_kind,p_code,p_label,p_sort_order,p_is_active}');
-- (2) service_role has EXECUTE
select ok(to_regprocedure(f.sig) is not null and has_function_privilege('service_role', to_regprocedure(f.sig), 'EXECUTE'),
  format('%s exists; service_role has EXECUTE', f.sig))
  from pg_temp.g28_fn f order by f.i;
-- (4) anon and authenticated have none
select ok(to_regprocedure(f.sig) is not null and not has_function_privilege(r, to_regprocedure(f.sig), 'EXECUTE'),
  format('%s exists; %s has no EXECUTE', f.sig, r))
  from pg_temp.g28_fn f
 cross join unnest(array['anon', 'authenticated']) with ordinality as y(r, j)
 order by f.i, j;
-- (2) PUBLIC has none (create function grants EXECUTE to PUBLIC by default: the migration must revoke it)
select ok(to_regprocedure(f.sig) is not null and not pg_temp.public_execute(to_regprocedure(f.sig)),
  format('%s exists; PUBLIC has no EXECUTE', f.sig))
  from pg_temp.g28_fn f order by f.i;
-- (2) return type
select is((select format_type(p.prorettype, null) from pg_proc p where p.oid = to_regprocedure(f.sig)), f.returns,
  format('%s returns %s', f.sig, f.returns))
  from pg_temp.g28_fn f order by f.i;
-- (2) argument names, in order
select is((select p.proargnames::text from pg_proc p where p.oid = to_regprocedure(f.sig)), f.args,
  format('%s argument names %s', f.sig, f.args))
  from pg_temp.g28_fn f order by f.i;
-- (2) attributes: service_day = language sql, STABLE, SECURITY DEFINER, search_path '' (N-1); ops_upsert_menu_item =
-- plpgsql, VOLATILE (it writes), SECURITY DEFINER, search_path '' (spec M2 header)
select is(
  (select format('lang=%s volatile=%s secdef=%s search_path_empty=%s', l.lanname, p.provolatile, p.prosecdef::text,
                 coalesce(p.proconfig @> array['search_path=""'], false)::text)
     from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = to_regprocedure('private.service_day(text, timestamp with time zone)')),
  'lang=sql volatile=s secdef=true search_path_empty=true',
  'private.service_day: language sql, STABLE, SECURITY DEFINER, search_path ''''');
select is(
  (select format('lang=%s volatile=%s secdef=%s search_path_empty=%s', l.lanname, p.provolatile, p.prosecdef::text,
                 coalesce(p.proconfig @> array['search_path=""'], false)::text)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('public.ops_upsert_menu_item(uuid, public.menu_item_kind, text, text, integer, boolean)')),
  'lang=plpgsql volatile=v secdef=true search_path_empty=true',
  'public.ops_upsert_menu_item: plpgsql, VOLATILE, SECURITY DEFINER, search_path ''''');
-- (2) one overload each (a second signature would escape the checks above)
select is((select count(*)::int from pg_proc p where p.pronamespace = n::regnamespace and p.proname = fn), 1,
  format('%s.%s: exactly one overload', n, fn))
  from (values (1, 'private', 'service_day'), (2, 'public', 'ops_upsert_menu_item')) as v(i, n, fn)
 order by i;
-- (1) guard: the private authenticated EXECUTE set is exact (0009/0022 list; service_day is service_role only).
-- 05 contract change #3 (A6): + the two D-24 helpers queue_member_name, visit_refunded (D-24 extended); still exact.
-- 05 T10 fix contract change #25 (#82): + queue_visit_extras (05-M4, D-24 extended); still exact.
select is(
  array(select distinct p.proname::text from pg_proc p
         where p.pronamespace = 'private'::regnamespace and has_function_privilege('authenticated', p.oid, 'EXECUTE')
         order by 1),
  array['can_reset_pin', 'has_center_role', 'is_platform_admin', 'my_center_ids', 'my_member_center_ids',
        'pin_change_pending', 'queue_member_name', 'queue_staff_names', 'queue_visit_extras', 'visible_profile_ids',
        'visit_refunded'],
  'guard: private EXECUTE set for authenticated = 02 five + 03 two + 05 three + 11 queue_staff_names (service_day not in it; 11 E-8)');

-- A7 (8): M2 part 2, public.member_check_in (spec M2 signature; no p_session_id: the A1 GoTrue probe was green,
-- D-51 not needed). EXECUTE service_role only (AC-14); argument names checked (member-checkin calls it by name) -----
create temp table g28_ci (sig text not null);
insert into pg_temp.g28_ci values
  ('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)');
select ok(to_regprocedure(c.sig) is not null and has_function_privilege('service_role', to_regprocedure(c.sig), 'EXECUTE'),
  format('%s exists; service_role has EXECUTE', c.sig))
  from pg_temp.g28_ci c;
select ok(to_regprocedure(c.sig) is not null and not has_function_privilege(r, to_regprocedure(c.sig), 'EXECUTE'),
  format('%s exists; %s has no EXECUTE', c.sig, r))
  from pg_temp.g28_ci c
 cross join unnest(array['anon', 'authenticated']) with ordinality as y(r, j)
 order by j;
select ok(to_regprocedure(c.sig) is not null and not pg_temp.public_execute(to_regprocedure(c.sig)),
  format('%s exists; PUBLIC has no EXECUTE', c.sig))
  from pg_temp.g28_ci c;
select is((select format_type(p.prorettype, null) from pg_proc p where p.oid = to_regprocedure(c.sig)), 'jsonb',
  format('%s returns jsonb', c.sig))
  from pg_temp.g28_ci c;
select is((select p.proargnames::text from pg_proc p where p.oid = to_regprocedure(c.sig)),
  '{p_actor,p_request_id,p_request_hash,p_center_slug,p_tea_flavor_id,p_surprise,p_temperature_id,p_shake_id,p_scan_to_submit_ms,p_ice_id}',
  format('%s argument names as spec M2', c.sig))
  from pg_temp.g28_ci c;
select is(
  (select format('lang=%s volatile=%s secdef=%s search_path_empty=%s', l.lanname, p.provolatile, p.prosecdef::text,
                 coalesce(p.proconfig @> array['search_path=""'], false)::text)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)')),
  'lang=plpgsql volatile=v secdef=true search_path_empty=true',
  'public.member_check_in: plpgsql, VOLATILE, SECURITY DEFINER, search_path ''''');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'member_check_in'), 1,
  'public.member_check_in: exactly one overload (no second signature escapes the checks above)');

select * from finish();
rollback;
