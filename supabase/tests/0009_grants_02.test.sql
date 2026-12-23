-- 02 step 6 (M1 part 2): grants, EXECUTE and policy shape for the 02 objects. AC-23, AC-35, D-14, D-24.
-- Spec: Data model → M1 (RLS helpers, Policies, View, Grants) and Test strategy §3. Catalog-driven where the
-- spec says "every", so M3 functions (steps 7–9) are covered when they land. 0002/0004 stay untouched.
-- Runs as the migration owner (postgres) unless a case switches role. No fixture rows needed.
begin;
create extension if not exists pgtap with schema extensions;
select plan(68);

-- table privileges, exact (17) ------------------------------------------------------------------------------
select table_privs_are('public', 'centers', 'anon', '{}'::text[], 'anon holds nothing on centers');
select table_privs_are('public', 'centers', 'authenticated', array['SELECT'], 'authenticated holds SELECT only on centers');
select table_privs_are('public', 'centers', 'service_role', array['INSERT', 'SELECT', 'UPDATE'], 'service_role holds SELECT, INSERT, UPDATE on centers');
select table_privs_are('public', 'role_assignments', 'anon', '{}'::text[], 'anon holds nothing on role_assignments');
select table_privs_are('public', 'role_assignments', 'authenticated', array['SELECT'], 'authenticated holds SELECT only on role_assignments');
select table_privs_are('public', 'role_assignments', 'service_role', array['INSERT', 'SELECT', 'UPDATE'], 'service_role holds SELECT, INSERT, UPDATE on role_assignments');
select table_privs_are('public', 'my_role_assignments', 'anon', '{}'::text[], 'anon holds nothing on my_role_assignments');
select table_privs_are('public', 'my_role_assignments', 'authenticated', array['SELECT'], 'authenticated holds SELECT only on my_role_assignments');
select table_privs_are('public', 'my_role_assignments', 'service_role', array['SELECT'], 'service_role holds SELECT only on my_role_assignments');
select table_privs_are('public', 'audit_events', 'anon', '{}'::text[], 'anon holds nothing on audit_events');
select table_privs_are('public', 'audit_events', 'authenticated', '{}'::text[], 'authenticated holds nothing on audit_events');
select table_privs_are('public', 'audit_events', 'service_role', array['INSERT', 'SELECT'], 'service_role holds SELECT, INSERT on audit_events');
select table_privs_are('public', 'idempotency_keys', 'anon', '{}'::text[], 'anon holds nothing on idempotency_keys');
select table_privs_are('public', 'idempotency_keys', 'authenticated', '{}'::text[], 'authenticated holds nothing on idempotency_keys');
select table_privs_are('public', 'idempotency_keys', 'service_role', array['DELETE', 'INSERT', 'SELECT', 'UPDATE'], 'service_role holds SELECT, INSERT, UPDATE, DELETE on idempotency_keys');
select table_privs_are('public', 'profiles', 'authenticated', array['SELECT'], 'authenticated holds SELECT only on profiles (unchanged)');
select table_privs_are('public', 'auth_pins', 'authenticated', '{}'::text[], 'authenticated holds no table-level privilege on auth_pins (column grant only)');

-- auth_pins column privileges (8) ---------------------------------------------------------------------------
select is(
  array(select a.attname::text from pg_attribute a
         where a.attrelid = 'public.auth_pins'::regclass and a.attnum > 0 and not a.attisdropped
           and has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')
         order by 1),
  array['must_change_pin', 'user_id'],
  'column_privs_are: authenticated may SELECT exactly auth_pins(user_id, must_change_pin)');
select column_privs_are('public', 'auth_pins', 'user_id', 'authenticated', array['SELECT'], 'authenticated: auth_pins.user_id SELECT only');
select column_privs_are('public', 'auth_pins', 'must_change_pin', 'authenticated', array['SELECT'], 'authenticated: auth_pins.must_change_pin SELECT only');
select column_privs_are('public', 'auth_pins', 'pin_hash', 'authenticated', '{}'::text[], 'authenticated: nothing on auth_pins.pin_hash');
select column_privs_are('public', 'auth_pins', 'failed_attempts', 'authenticated', '{}'::text[], 'authenticated: nothing on auth_pins.failed_attempts');
select column_privs_are('public', 'auth_pins', 'locked_until', 'authenticated', '{}'::text[], 'authenticated: nothing on auth_pins.locked_until');
select column_privs_are('public', 'auth_pins', 'updated_at', 'authenticated', '{}'::text[], 'authenticated: nothing on auth_pins.updated_at');
select is_empty($$
  select a.attname from pg_attribute a
   where a.attrelid = 'public.auth_pins'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT, INSERT, UPDATE, REFERENCES')
$$, 'anon holds no column privilege on auth_pins');

-- AC-35 as authenticated (6) -------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000901","role":"authenticated"}', true);
select lives_ok($$ select user_id, must_change_pin from public.auth_pins $$, 'AC-35: authenticated can select auth_pins(user_id, must_change_pin)');
select throws_ok($$ select pin_hash from public.auth_pins $$, '42501', null, 'AC-35: select pin_hash from auth_pins as authenticated → 42501');
select throws_ok($$ select failed_attempts from public.auth_pins $$, '42501', null, 'AC-35: select failed_attempts from auth_pins as authenticated → 42501');
select throws_ok($$ select locked_until from public.auth_pins $$, '42501', null, 'AC-35: select locked_until from auth_pins as authenticated → 42501');
select throws_ok($$ select updated_at from public.auth_pins $$, '42501', null, 'AC-35: select updated_at from auth_pins as authenticated → 42501');
select throws_ok($$ select * from public.auth_pins $$, '42501', null, 'AC-35: select * from auth_pins as authenticated → 42501');
reset role;

-- SECURITY DEFINER functions in public (4) -----------------------------------------------------------------
-- 06 (existing-test change #1, owner 11 Dec decision 3; D-60): the former single "no EXECUTE for public, anon,
-- authenticated" line is split: (a) PUBLIC and authenticated still none on every public definer; (b) the public
-- definers with anon EXECUTE are exactly {public.tv_board(text), public.tv_center(text), public.tv_settings()} (09 swap;
-- sorted array equality, so another function, a missing one or an overload fails). Red before 06-M1: (b) has {}.
create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE')
$$;
select is_empty($$
  select p.oid::regprocedure::text from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     and (pg_temp.public_execute(p.oid)
          or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
$$, 'every SECURITY DEFINER function in public: no EXECUTE for public, authenticated');
select is(
  (select coalesce(array_agg(f.sig order by f.sig collate "C"), '{}')
     from (select format('public.%s(%s)', p.proname, oidvectortypes(p.proargtypes)) as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prosecdef
              and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
              and has_function_privilege('anon', p.oid, 'EXECUTE')) f),
  array['public.tv_board(text)', 'public.tv_center(text)', 'public.tv_settings()']::text[],
  'public definers with anon EXECUTE = exactly {public.tv_board(text), public.tv_center(text), public.tv_settings()} (06/09, D-60)');
select is_empty($$
  select p.oid::regprocedure::text from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     and not has_function_privilege('service_role', p.oid, 'EXECUTE')
$$, 'every SECURITY DEFINER function in public: service_role has EXECUTE');
select ok((select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef) >= 2,
  'definer checks are not vacuous (hit_rate_limit, pin_attempt at least)');

-- private schema EXECUTE (D-24) (5) -----------------------------------------------------------------------
select is(
  array(select distinct p.proname::text from pg_proc p
         where p.pronamespace = 'private'::regnamespace and has_function_privilege('authenticated', p.oid, 'EXECUTE')
         order by 1),
  array['can_reset_pin', 'has_center_role', 'is_platform_admin', 'my_center_ids', 'my_member_center_ids',
        'pin_change_pending', 'queue_member_name', 'queue_staff_names', 'queue_visit_extras', 'visible_profile_ids',
        'visit_refunded'],
  'private EXECUTE set for authenticated = exactly {pin_change_pending, my_center_ids, is_platform_admin, has_center_role, visible_profile_ids} + 03 {my_member_center_ids, can_reset_pin} + 05 {queue_member_name, visit_refunded, queue_visit_extras} + 11 {queue_staff_names} (contract changes #2, #24; D-24 extended; 11 E-8)');
select is(
  array(select n from unnest(array['has_center_role', 'is_platform_admin', 'my_center_ids', 'pin_change_pending',
                                   'user_center_ids', 'user_is_platform_admin', 'user_pin_pending', 'visible_profile_ids']) n
        except
        select p.proname::text from pg_proc p
         where p.pronamespace = 'private'::regnamespace and has_function_privilege('service_role', p.oid, 'EXECUTE')
        order by 1),
  '{}'::text[],
  'service_role has EXECUTE on all 8 RLS helpers (missing ones listed)');
select is_empty($$
  select p.oid::regprocedure::text from pg_proc p
   where p.pronamespace = 'private'::regnamespace
     and (has_function_privilege('anon', p.oid, 'EXECUTE') or pg_temp.public_execute(p.oid))
$$, 'no private function is EXECUTE for anon or public');
select is_empty($$
  select p.oid::regprocedure::text from pg_proc p
   where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
     and p.prorettype = 'trigger'::regtype
     and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     and (pg_temp.public_execute(p.oid)
          or has_function_privilege('anon', p.oid, 'EXECUTE')
          or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
$$, 'trigger functions are not EXECUTE for public, anon or authenticated');
select ok((select count(*) from pg_proc p where p.pronamespace = 'private'::regnamespace and p.prorettype = 'trigger'::regtype) >= 3,
  'trigger check is not vacuous (centers, role_assignments, audit_events trigger functions)');

-- RLS helper signatures and attributes (9) -----------------------------------------------------------------
create function pg_temp.returns_of(p_sig text) returns text language sql stable as $$
  select (case when p.proretset then 'setof ' else '' end) || format_type(p.prorettype, null)
    from pg_proc p where p.oid = to_regprocedure(p_sig)
$$;
select is(pg_temp.returns_of('private.user_pin_pending(uuid)'), 'boolean', 'private.user_pin_pending(uuid) returns boolean');
select is(pg_temp.returns_of('private.user_center_ids(uuid, public.staff_role[])'), 'setof uuid', 'private.user_center_ids(uuid, staff_role[]) returns setof uuid');
select is(pg_temp.returns_of('private.user_is_platform_admin(uuid)'), 'boolean', 'private.user_is_platform_admin(uuid) returns boolean');
select is(pg_temp.returns_of('private.pin_change_pending()'), 'boolean', 'private.pin_change_pending() returns boolean');
select is(pg_temp.returns_of('private.my_center_ids(public.staff_role[])'), 'setof uuid', 'private.my_center_ids(staff_role[]) returns setof uuid');
select is(pg_temp.returns_of('private.is_platform_admin()'), 'boolean', 'private.is_platform_admin() returns boolean');
select is(pg_temp.returns_of('private.has_center_role(uuid, public.staff_role[])'), 'boolean', 'private.has_center_role(uuid, staff_role[]) returns boolean');
select is(pg_temp.returns_of('private.visible_profile_ids()'), 'setof uuid', 'private.visible_profile_ids() returns setof uuid');
select is_empty($$
  select p.proname from pg_proc p
   where p.pronamespace = 'private'::regnamespace
     and p.proname in ('user_pin_pending', 'user_center_ids', 'user_is_platform_admin', 'pin_change_pending',
                       'my_center_ids', 'is_platform_admin', 'has_center_role', 'visible_profile_ids')
     and not (p.prosecdef and p.provolatile = 's' and coalesce(p.proconfig @> array['search_path=""'], false))
$$, 'RLS helpers are SECURITY DEFINER, STABLE, search_path ''''');

-- schema private (3) ---------------------------------------------------------------------------------------
select ok(not has_schema_privilege('anon', 'private', 'USAGE'), 'anon has no USAGE on schema private');
select schema_privs_are('private', 'authenticated', array['USAGE'], 'authenticated holds USAGE only on schema private');
select schema_privs_are('private', 'service_role', array['USAGE'], 'service_role holds USAGE only on schema private');

-- view shape (2) -------------------------------------------------------------------------------------------
select ok(coalesce((select 'security_invoker=true' = any(c.reloptions) from pg_class c
                     where c.oid = to_regclass('public.my_role_assignments') and c.relkind = 'v'), false),
  'my_role_assignments is a view with security_invoker = true');
select columns_are('public', 'my_role_assignments',
  array['id', 'role', 'center_id', 'center_name', 'center_slug', 'center_location', 'center_timezone'],
  'my_role_assignments columns = id, role, center_id, center_name, center_slug, center_location, center_timezone');

-- policies: names, SELECT only, to authenticated; no write policies (14) -----------------------------------
select policies_are('public', 'centers', array['centers_select', 'centers_select_member'], 'centers policies = {centers_select, centers_select_member}');
select policies_are('public', 'role_assignments', array['role_assignments_select'], 'role_assignments policies = {role_assignments_select}');
select policies_are('public', 'profiles', array['profiles_select_own', 'profiles_select_managed'], 'profiles policies = {profiles_select_own, profiles_select_managed}');
select policies_are('public', 'auth_pins', array['auth_pins_select_managed', 'auth_pins_select_members'], 'auth_pins policies = {auth_pins_select_managed, auth_pins_select_members}');
select policy_cmd_is('public', 'centers', 'centers_select', 'select', 'centers_select is FOR SELECT');
select policy_cmd_is('public', 'role_assignments', 'role_assignments_select', 'select', 'role_assignments_select is FOR SELECT');
select policy_cmd_is('public', 'profiles', 'profiles_select_own', 'select', 'profiles_select_own is FOR SELECT');
select policy_cmd_is('public', 'profiles', 'profiles_select_managed', 'select', 'profiles_select_managed is FOR SELECT');
select policy_cmd_is('public', 'auth_pins', 'auth_pins_select_managed', 'select', 'auth_pins_select_managed is FOR SELECT');
select policy_roles_are('public', 'centers', 'centers_select', array['authenticated'], 'centers_select is TO authenticated');
select policy_roles_are('public', 'role_assignments', 'role_assignments_select', array['authenticated'], 'role_assignments_select is TO authenticated');
select policy_roles_are('public', 'profiles', 'profiles_select_own', array['authenticated'], 'profiles_select_own is TO authenticated');
select policy_roles_are('public', 'profiles', 'profiles_select_managed', array['authenticated'], 'profiles_select_managed is TO authenticated');
select policy_roles_are('public', 'auth_pins', 'auth_pins_select_managed', array['authenticated'], 'auth_pins_select_managed is TO authenticated');

select * from finish();
rollback;
