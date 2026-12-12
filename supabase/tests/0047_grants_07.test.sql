-- 07-A grants (step A5; AC-11; spec Data model → "M1–M3 grants summary", D-14, D-23, D-64; Test strategy §3 row 11;
-- owner condition on ruled §9 #15, 12 Dec 13:04).
--   * audit_events: table privileges unchanged (anon {}, authenticated {} — column grant only, service_role
--     {INSERT, SELECT}); column privileges: anon none, authenticated SELECT on exactly the 11 columns (no request_id,
--     no INSERT/UPDATE/REFERENCES); `select *` and `select request_id` → 42501 for anon and authenticated;
--   * RLS policies on audit_events = exactly {audit_events_select_admin}: SELECT, to authenticated, permissive, using
--     is_platform_admin() or my_center_ids('{center_admin}');
--   * console_audit_events: anon {}, authenticated {SELECT}, service_role {SELECT}; security_invoker = true;
--   * global sweep: every explicit column grant to authenticated (or PUBLIC) in public / private = auth_pins 2 +
--     platform_settings 3 + audit_events 11 (new and stricter; any 08 column grant must update this line);
--   * public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid): EXECUTE service_role only;
--   * ledger_entry_type holds 'adjustment';
--   * #15 condition: private.credit_ledger_adjustment_complete(): no EXECUTE for PUBLIC, anon, authenticated and
--     service_role; returns trigger, SECURITY INVOKER, search_path ''.
-- Runs as the migration owner (postgres). No fixture rows needed. No case aborts the file: new objects are resolved
-- with to_regclass / to_regprocedure, and statements run inside exception blocks.
-- my_center_ids takes public.staff_role[], so pg_policies.qual renders the literal as '{center_admin}'::staff_role[]
-- (A5 fix, 12 Dec: the first version looked for ::text[]).
-- Red before A5 (M3 missing; CI db): authenticated column privileges (have none), policies_are (have none), the
-- policy shape line, the three console_audit_events table_privs_are lines ("does not exist"), security_invoker, the
-- global sweep (have 5 grants, want 16).
-- Green on arrival (guards): the 3 audit_events table_privs_are lines, anon column privileges, the 4 statement
-- refusals, admin_adjust_credits ×2, the enum value, credit_ledger_adjustment_complete ×2 (#15).
begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE')
$$;

-- audit_events table privileges (3): unchanged (column grants are not table privileges) -----------------------------
select table_privs_are('public', 'audit_events', r, p, format('%s holds %s on audit_events (table level, unchanged)', r, d))
  from (values (1, 'anon', '{}'::text[], 'nothing'),
               (2, 'authenticated', '{}'::text[], 'nothing (column grant only)'),
               (3, 'service_role', array['INSERT', 'SELECT'], 'SELECT, INSERT')) as x(i, r, p, d)
 order by i;

-- audit_events column privileges (2): every (privilege, column) pair a role holds, in column order -----------------
create function pg_temp.col_privs(p_role text) returns text language sql stable as $$
  select coalesce((select string_agg(pr || ':' || a.attname, ',' order by a.attnum, pr collate "C")
                     from pg_attribute a
                    cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) as u(pr)
                    where a.attrelid = 'public.audit_events'::regclass and a.attnum > 0 and not a.attisdropped
                      and has_column_privilege(p_role, a.attrelid, a.attnum, pr)), '')
$$;
select is(pg_temp.col_privs('anon'), '', 'audit_events columns: anon holds no column privilege');
select is(pg_temp.col_privs('authenticated'),
  'SELECT:id,SELECT:occurred_at,SELECT:actor_id,SELECT:actor_role,SELECT:action,SELECT:object_type,SELECT:object_id,'
  'SELECT:center_id,SELECT:reason,SELECT:before,SELECT:after',
  'AC-11 audit_events columns: authenticated SELECT on exactly the 11 columns (no request_id; no INSERT/UPDATE/REFERENCES)');

-- `select *` and `select request_id` → 42501 (4) ------------------------------------------------------------------
create function pg_temp.sqlstate47(p_role text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', case p_role when 'anon' then '{"role":"anon"}'
                                                    else '{"role":"authenticated"}' end, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
    v := 'succeeded';
  exception when others then
    v := sqlstate;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
select is(pg_temp.sqlstate47(x.r, x.q), '42501', format('AC-11 %s: %s → 42501', x.r, x.q))
  from (values (1, 'anon', 'select * from public.audit_events'),
               (2, 'anon', 'select request_id from public.audit_events'),
               (3, 'authenticated', 'select * from public.audit_events'),
               (4, 'authenticated', 'select request_id from public.audit_events')) as x(i, r, q)
 order by x.i;

-- policies (2) -----------------------------------------------------------------------------------------------------
select policies_are('public', 'audit_events', array['audit_events_select_admin'],
  'AC-11 RLS policies on audit_events = exactly {audit_events_select_admin}');
select is(
  (select format('cmd=%s roles=%s permissive=%s pa=%s ca=%s with_check=%s', p.cmd, p.roles, p.permissive,
                 p.qual like '%private.is_platform_admin()%',
                 p.qual like '%private.my_center_ids(''{center_admin}''::staff_role[])%', p.with_check is null)
     from pg_policies p where p.schemaname = 'public' and p.tablename = 'audit_events'
      and p.policyname = 'audit_events_select_admin'),
  'cmd=SELECT roles={authenticated} permissive=PERMISSIVE pa=t ca=t with_check=t',
  'AC-11 audit_events_select_admin: SELECT to authenticated, permissive, using is_platform_admin() or my_center_ids(''{center_admin}''), no WITH CHECK');

-- console_audit_events (4) -------------------------------------------------------------------------------------------
select table_privs_are('public', 'console_audit_events', r, p,
    format('%s holds %s on console_audit_events', r, case when r = 'anon' then 'nothing' else 'SELECT only' end))
  from (values (1, 'anon', '{}'::text[]), (2, 'authenticated', array['SELECT']), (3, 'service_role', array['SELECT']))
       as x(i, r, p)
 order by i;
select is(
  (select format('kind=%s security_invoker=%s', c.relkind, coalesce('security_invoker=true' = any (c.reloptions), false))
     from pg_class c where c.oid = to_regclass('public.console_audit_events')),
  'kind=v security_invoker=t',
  'D-64 console_audit_events is a view with security_invoker = true (no definer view)');

-- global sweep (1): explicit column grants to authenticated or PUBLIC in public / private ---------------------------
select is(
  array(select format('%s.%s:%s', c.relname, a.attname, x.privilege_type)
          from pg_attribute a
          join pg_class c on c.oid = a.attrelid
          join pg_namespace n on n.oid = c.relnamespace
         cross join lateral aclexplode(a.attacl) x
         where n.nspname in ('public', 'private') and a.attacl is not null and a.attnum > 0 and not a.attisdropped
           and x.grantee in (0, 'authenticated'::regrole::oid)
         order by c.relname collate "C", a.attnum, x.privilege_type collate "C"),
  array['audit_events.id:SELECT', 'audit_events.occurred_at:SELECT', 'audit_events.actor_id:SELECT',
        'audit_events.actor_role:SELECT', 'audit_events.action:SELECT', 'audit_events.object_type:SELECT',
        'audit_events.object_id:SELECT', 'audit_events.center_id:SELECT', 'audit_events.reason:SELECT',
        'audit_events.before:SELECT', 'audit_events.after:SELECT',
        'auth_pins.user_id:SELECT', 'auth_pins.must_change_pin:SELECT',
        'platform_settings.staff_poll_interval_ms:SELECT', 'platform_settings.tv_poll_interval_ms:SELECT',
        'platform_settings.tv_served_linger_s:SELECT'],
  'AC-11 global sweep: authenticated column grants = auth_pins 2 + platform_settings 3 + audit_events 11 (nothing else in public/private)');

-- admin_adjust_credits (2): EXECUTE service_role only -------------------------------------------------------------
select ok(to_regprocedure('public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)') is not null
          and has_function_privilege('service_role',
                to_regprocedure('public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)'), 'EXECUTE'),
  'public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid) exists; service_role has EXECUTE');
select ok(to_regprocedure('public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)') is not null
          and not pg_temp.public_execute(
                to_regprocedure('public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)'))
          and not has_function_privilege('anon',
                to_regprocedure('public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)'), 'EXECUTE')
          and not has_function_privilege('authenticated',
                to_regprocedure('public.admin_adjust_credits(uuid, uuid, text, uuid, uuid, integer, text, uuid)'), 'EXECUTE'),
  'public.admin_adjust_credits exists; no EXECUTE for PUBLIC, anon, authenticated');

-- enum (1) ----------------------------------------------------------------------------------------------------------
select ok(coalesce('adjustment' = any (enum_range(null::public.ledger_entry_type)::text[]), false),
  'ledger_entry_type holds the value adjustment (M1)');

-- #15 condition (2): private.credit_ledger_adjustment_complete() ----------------------------------------------------
select ok(
  to_regprocedure('private.credit_ledger_adjustment_complete()') is not null
  and not pg_temp.public_execute(to_regprocedure('private.credit_ledger_adjustment_complete()'))
  and not has_function_privilege('anon', to_regprocedure('private.credit_ledger_adjustment_complete()'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('private.credit_ledger_adjustment_complete()'), 'EXECUTE')
  and not has_function_privilege('service_role', to_regprocedure('private.credit_ledger_adjustment_complete()'), 'EXECUTE'),
  '#15: private.credit_ledger_adjustment_complete() exists; no EXECUTE for PUBLIC, anon, authenticated, service_role');
select is(
  (select format('returns=%s secdef=%s search_path_empty=%s', p.prorettype::regtype, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false))
     from pg_proc p where p.oid = to_regprocedure('private.credit_ledger_adjustment_complete()')),
  'returns=trigger secdef=f search_path_empty=t',
  '#15: private.credit_ledger_adjustment_complete() returns trigger, is SECURITY INVOKER and sets search_path ''''');

select * from finish();
rollback;
