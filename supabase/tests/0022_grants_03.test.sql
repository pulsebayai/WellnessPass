-- 03 step A4 (M1 part 2): grants and EXECUTE for the 03 objects. AC-23, D-14, A-37, D-24 (extended).
-- Spec: Data model → M1 RLS/helpers (EXECUTE column), M1 grants table, M1 triggers; Test strategy §1 row 23.
-- 0009 (approved change #1) pins the exact authenticated EXECUTE set in private; this file pins each new helper.
-- T-2: 'EXECUTE service_role only' for the new public.admin_* functions is appended when they exist: A5 (the
-- 4 member functions, section at the end of this file), A6 (the 3 ledger functions).
-- Runs as the migration owner (postgres). No fixture rows needed.
-- Red before A4: the first case aborts with `function private.my_member_center_ids() does not exist` (42883),
-- because has_function_privilege(role, '<signature>', …) resolves the signature first.
begin;
create extension if not exists pgtap with schema extensions;
select plan(94);

create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE')
$$;

-- private helper grants (12): spec M1 helpers table ---------------------------------------------------------
select ok(has_function_privilege('authenticated', 'private.my_member_center_ids()', 'EXECUTE'),
  'private.my_member_center_ids(): authenticated has EXECUTE (D-24 exception)');
select ok(has_function_privilege('service_role', 'private.my_member_center_ids()', 'EXECUTE'),
  'private.my_member_center_ids(): service_role has EXECUTE');
select ok(not has_function_privilege('anon', 'private.my_member_center_ids()', 'EXECUTE'),
  'private.my_member_center_ids(): anon has no EXECUTE');
select ok(not pg_temp.public_execute('private.my_member_center_ids()'::regprocedure),
  'private.my_member_center_ids(): PUBLIC has no EXECUTE');

select ok(has_function_privilege('authenticated', 'private.can_reset_pin(uuid, uuid)', 'EXECUTE'),
  'private.can_reset_pin(uuid, uuid): authenticated has EXECUTE (D-24 exception)');
select ok(has_function_privilege('service_role', 'private.can_reset_pin(uuid, uuid)', 'EXECUTE'),
  'private.can_reset_pin(uuid, uuid): service_role has EXECUTE');
select ok(not has_function_privilege('anon', 'private.can_reset_pin(uuid, uuid)', 'EXECUTE'),
  'private.can_reset_pin(uuid, uuid): anon has no EXECUTE');
select ok(not pg_temp.public_execute('private.can_reset_pin(uuid, uuid)'::regprocedure),
  'private.can_reset_pin(uuid, uuid): PUBLIC has no EXECUTE');

select ok(has_function_privilege('service_role', 'private.reset_pin_decision(uuid, uuid, uuid)', 'EXECUTE'),
  'private.reset_pin_decision(uuid, uuid, uuid): service_role has EXECUTE');
select ok(not has_function_privilege('authenticated', 'private.reset_pin_decision(uuid, uuid, uuid)', 'EXECUTE'),
  'private.reset_pin_decision(uuid, uuid, uuid): authenticated has no EXECUTE (explicit actor id: service_role only)');
select ok(not has_function_privilege('anon', 'private.reset_pin_decision(uuid, uuid, uuid)', 'EXECUTE'),
  'private.reset_pin_decision(uuid, uuid, uuid): anon has no EXECUTE');
select ok(not pg_temp.public_execute('private.reset_pin_decision(uuid, uuid, uuid)'::regprocedure),
  'private.reset_pin_decision(uuid, uuid, uuid): PUBLIC has no EXECUTE');

-- helper signatures and attributes (4) ----------------------------------------------------------------------
create function pg_temp.returns_of(p_sig text) returns text language sql stable as $$
  select (case when p.proretset then 'setof ' else '' end) || format_type(p.prorettype, null)
    from pg_proc p where p.oid = to_regprocedure(p_sig)
$$;
select is(pg_temp.returns_of('private.my_member_center_ids()'), 'setof uuid', 'private.my_member_center_ids() returns setof uuid');
select is(pg_temp.returns_of('private.can_reset_pin(uuid, uuid)'), 'boolean', 'private.can_reset_pin(uuid, uuid) returns boolean');
select is(pg_temp.returns_of('private.reset_pin_decision(uuid, uuid, uuid)'), 'text', 'private.reset_pin_decision(uuid, uuid, uuid) returns text');
select is(
  array(select p.proname::text from pg_proc p
         where p.pronamespace = 'private'::regnamespace
           and p.proname in ('my_member_center_ids', 'can_reset_pin', 'reset_pin_decision')
           and p.prosecdef and p.provolatile = 's' and coalesce(p.proconfig @> array['search_path=""'], false)
         order by p.proname::text collate "C"),
  array['can_reset_pin', 'my_member_center_ids', 'reset_pin_decision'],
  'the 3 new helpers are SECURITY DEFINER, STABLE, search_path ''''');

-- table privileges, exact (27): 5 tables + 4 views × anon / authenticated / service_role ----------------------
select table_privs_are('public', t, 'anon', '{}'::text[], format('anon holds nothing on %s', t))
  from unnest(array['center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes',
                    'member_roster', 'my_memberships', 'ledger_history', 'member_reset_permission']) with ordinality as x(t, i)
 order by i;
select table_privs_are('public', t, 'authenticated', array['SELECT'], format('authenticated holds SELECT only on %s', t))
  from unnest(array['center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes',
                    'member_roster', 'my_memberships', 'ledger_history', 'member_reset_permission']) with ordinality as x(t, i)
 order by i;
select table_privs_are('public', t, 'service_role', array['SELECT'], format('service_role holds SELECT only on %s (writes only in definer functions)', t))
  from unnest(array['center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes',
                    'member_roster', 'my_memberships', 'ledger_history', 'member_reset_permission']) with ordinality as x(t, i)
 order by i;

-- type USAGE (4) --------------------------------------------------------------------------------------------
select ok(has_type_privilege(r, ty, 'USAGE'), format('%s has USAGE on %s', r, ty))
  from unnest(array['public.membership_status', 'public.ledger_entry_type']) with ordinality as a(ty, ti)
 cross join unnest(array['authenticated', 'service_role']) with ordinality as b(r, ri)
 order by ti, ri;

-- trigger functions: no EXECUTE for PUBLIC, anon, authenticated (5) ------------------------------------------
select ok(
  to_regprocedure(f) is not null
  and not pg_temp.public_execute(to_regprocedure(f))
  and not has_function_privilege('anon', to_regprocedure(f), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE'),
  format('%s exists; no EXECUTE for PUBLIC, anon, authenticated', f))
  from unnest(array['private.history_immutable()', 'private.center_memberships_before_update()',
                    'private.subscriptions_before_update()', 'private.credit_ledger_reserved_types()',
                    'private.credit_ledger_before_insert()']) with ordinality as x(f, i)
 order by i;

-- 0 new sequences (1): uuid keys only, so A-37 has nothing to revoke -----------------------------------------
select is_empty($$
  select s.relname from pg_class s
    join pg_depend d on d.classid = 'pg_class'::regclass and d.objid = s.oid and d.refclassid = 'pg_class'::regclass
    join pg_class t on t.oid = d.refobjid
   where s.relkind = 'S'
     and t.relnamespace = 'public'::regnamespace
     and t.relname in ('center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes')
$$, 'no sequence belongs to any of the five 03 tables');

-- audit_reason_required widened (4): spec M1 audit constraint. Owner insert without a reason → 23514 (no
-- constraint text in the spec for these actions, so errcode only). The 02 actions stay covered by 0007.
select throws_ok(
  format($$ insert into public.audit_events (actor_role, action, object_type, object_id) values ('center_admin', %L, 'membership', gen_random_uuid()) $$, a),
  '23514', null,
  format('audit_reason_required: %s without reason → 23514', a))
  from unnest(array['member.paused', 'member.resumed', 'credit.opening_balance', 'credit.voided']) with ordinality as r(a, i)
 order by i;

-- A5 (T-2): the 4 member functions (spec M2: plpgsql, SECURITY DEFINER, search_path '', EXECUTE service_role
-- only; AC-23) (21). Red before A5: the first case aborts with 42883
-- `function public.admin_check_member(uuid, uuid) does not exist` (has_function_privilege resolves the signature).
select ok(has_function_privilege('service_role', f, 'EXECUTE'), format('%s: service_role has EXECUTE', f))
  from unnest(array['public.admin_check_member(uuid, uuid)',
                    'public.admin_create_or_attach_member(uuid, uuid, text, uuid, text, text, boolean, text, uuid, text)',
                    'public.admin_update_member_name(uuid, uuid, text, uuid, text)',
                    'public.admin_set_membership_status(uuid, uuid, text, uuid, public.membership_status, text)'])
       with ordinality as x(f, i)
 order by i;
select ok(not has_function_privilege(r, f, 'EXECUTE'), format('%s: %s has no EXECUTE', f, r))
  from unnest(array['public.admin_check_member(uuid, uuid)',
                    'public.admin_create_or_attach_member(uuid, uuid, text, uuid, text, text, boolean, text, uuid, text)',
                    'public.admin_update_member_name(uuid, uuid, text, uuid, text)',
                    'public.admin_set_membership_status(uuid, uuid, text, uuid, public.membership_status, text)'])
       with ordinality as x(f, i)
 cross join unnest(array['anon', 'authenticated']) with ordinality as y(r, j)
 order by i, j;
select ok(to_regprocedure(f) is not null and not pg_temp.public_execute(to_regprocedure(f)), format('%s: PUBLIC has no EXECUTE', f))
  from unnest(array['public.admin_check_member(uuid, uuid)',
                    'public.admin_create_or_attach_member(uuid, uuid, text, uuid, text, text, boolean, text, uuid, text)',
                    'public.admin_update_member_name(uuid, uuid, text, uuid, text)',
                    'public.admin_set_membership_status(uuid, uuid, text, uuid, public.membership_status, text)'])
       with ordinality as x(f, i)
 order by i;
select is(pg_temp.returns_of(f), t, format('%s returns %s', f, t))
  from (values (1, 'public.admin_check_member(uuid, uuid)', 'text'),
               (2, 'public.admin_create_or_attach_member(uuid, uuid, text, uuid, text, text, boolean, text, uuid, text)', 'jsonb'),
               (3, 'public.admin_update_member_name(uuid, uuid, text, uuid, text)', 'jsonb'),
               (4, 'public.admin_set_membership_status(uuid, uuid, text, uuid, public.membership_status, text)', 'jsonb'))
       as v(i, f, t)
 order by i;
select is(
  array(select p.proname::text from pg_proc p
         where p.pronamespace = 'public'::regnamespace
           and p.proname in ('admin_check_member', 'admin_create_or_attach_member', 'admin_update_member_name',
                             'admin_set_membership_status')
           and p.prosecdef and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
           and coalesce(p.proconfig @> array['search_path=""'], false)
         order by p.proname::text collate "C"),
  array['admin_check_member', 'admin_create_or_attach_member', 'admin_set_membership_status', 'admin_update_member_name'],
  'the 4 member functions are plpgsql, SECURITY DEFINER, search_path '''' (one overload each)');

-- A6 (T-2): the 3 ledger functions (spec M2: plpgsql, SECURITY DEFINER, search_path '', EXECUTE service_role
-- only; AC-23) (16). Red before A6: the first case aborts with 42883
-- `function public.admin_record_grant(uuid, uuid, text, uuid, integer, text) does not exist`.
select ok(has_function_privilege('service_role', f, 'EXECUTE'), format('%s: service_role has EXECUTE', f))
  from unnest(array['public.admin_record_grant(uuid, uuid, text, uuid, integer, text)',
                    'public.admin_record_opening_balance(uuid, uuid, text, uuid, integer, text)',
                    'public.admin_void_entry(uuid, uuid, text, uuid, text)'])
       with ordinality as x(f, i)
 order by i;
select ok(not has_function_privilege(r, f, 'EXECUTE'), format('%s: %s has no EXECUTE', f, r))
  from unnest(array['public.admin_record_grant(uuid, uuid, text, uuid, integer, text)',
                    'public.admin_record_opening_balance(uuid, uuid, text, uuid, integer, text)',
                    'public.admin_void_entry(uuid, uuid, text, uuid, text)'])
       with ordinality as x(f, i)
 cross join unnest(array['anon', 'authenticated']) with ordinality as y(r, j)
 order by i, j;
select ok(to_regprocedure(f) is not null and not pg_temp.public_execute(to_regprocedure(f)), format('%s: PUBLIC has no EXECUTE', f))
  from unnest(array['public.admin_record_grant(uuid, uuid, text, uuid, integer, text)',
                    'public.admin_record_opening_balance(uuid, uuid, text, uuid, integer, text)',
                    'public.admin_void_entry(uuid, uuid, text, uuid, text)'])
       with ordinality as x(f, i)
 order by i;
select is(pg_temp.returns_of(f), t, format('%s returns %s', f, t))
  from (values (1, 'public.admin_record_grant(uuid, uuid, text, uuid, integer, text)', 'jsonb'),
               (2, 'public.admin_record_opening_balance(uuid, uuid, text, uuid, integer, text)', 'jsonb'),
               (3, 'public.admin_void_entry(uuid, uuid, text, uuid, text)', 'jsonb'))
       as v(i, f, t)
 order by i;
select is(
  array(select p.proname::text from pg_proc p
         where p.pronamespace = 'public'::regnamespace
           and p.proname in ('admin_record_grant', 'admin_record_opening_balance', 'admin_void_entry')
           and p.prosecdef and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
           and coalesce(p.proconfig @> array['search_path=""'], false)
         order by p.proname::text collate "C"),
  array['admin_record_grant', 'admin_record_opening_balance', 'admin_void_entry'],
  'the 3 ledger functions are plpgsql, SECURITY DEFINER, search_path '''' (one overload each)');

select * from finish();
rollback;
