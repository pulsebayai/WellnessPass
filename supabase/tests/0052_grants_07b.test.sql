-- 07-B grants summary (step B5; spec-07b.md "Grants summary (07-B)", M5 parts 1–6, M4 trigger functions; AC-B9
-- "EXECUTE on queue_create_guest_visit: service_role only"; D-14, D-22, D-24, D-56 amended, D-60; plan-07b B5 "Tests
-- first (tester, 15 Dec)").
--   * public.queue_create_guest_visit: exactly one overload, SECURITY DEFINER, proconfig exactly {search_path=""},
--     EXECUTE service_role only (none for PUBLIC, anon, authenticated);
--   * ACLs restated by M4/M5 (create or replace keeps an ACL only if restated; the spec restates them): EXECUTE of
--     public.queue_cancel_visit and public.queue_refund_visit = service_role only; private.close_stale_visits and the
--     three trigger functions private.visits_check_complete, private.orders_before_insert, private.visits_before_update
--     = nobody among PUBLIC, anon, authenticated, service_role;
--   * the three views staff_queue, staff_unserved_visits, console_audit_events: a view (relkind v) with
--     security_invoker = true; table privileges exactly: PUBLIC and anon nothing, authenticated SELECT, service_role
--     SELECT (no INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER);
--   * <view>.visit_kind has type visit_kind and is the last column (staff_queue / staff_unserved_visits: the 24th,
--     after refunded; console_audit_events: after center_timezone);
--   * type public.visit_kind: USAGE for authenticated and service_role (anon: PUBLIC default, not pinned, as 04).
-- Privileges are read from the catalog (aclexplode of proacl / has_*_privilege) through to_regprocedure /
-- to_regclass, so a missing object is one not-ok line ('missing'), never a file abort. Local-stack ACLs only (hosted
-- default privileges: nightly drift check).
-- Red before B5 (M5 parts 5–6 absent; CI db): the three visit_kind lines (no such column: have '<no column>').
-- Green on arrival (listed, not red evidence): the queue_create_guest_visit line (B3), the 6 restated-ACL lines
-- (B2–B4), the 3 view privilege / security_invoker lines (07-A grants; B5 restates them), the USAGE line (B2).
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

-- EXECUTE grantees of a function among PUBLIC, anon, authenticated, service_role (sorted), or 'missing'
create function pg_temp.exec52(p_sig text) returns text language sql stable as $$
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
-- table privileges of a role on a relation, sorted ('' = none), or 'missing'
create function pg_temp.priv52(p_rel text, p_role text) returns text language sql stable as $$
  select case when to_regclass(p_rel) is null then 'missing'
              else coalesce((select string_agg(pr, ',' order by pr collate "C")
                               from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES',
                                                 'TRIGGER']) as pr
                              where has_table_privilege(p_role, to_regclass(p_rel), pr)), '') end $$;

-- queue_create_guest_visit (1) -------------------------------------------------------------------------------------
select is(
  (select format('overloads=%s definer=%s config=%s execute={%s}',
                 (select count(*) from pg_proc p
                   where p.pronamespace = 'public'::regnamespace and p.proname = 'queue_create_guest_visit'),
                 coalesce((select p.prosecdef::text from pg_proc p
                            where p.oid = to_regprocedure('public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)')), 'missing'),
                 coalesce((select p.proconfig::text from pg_proc p
                            where p.oid = to_regprocedure('public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)')), 'missing'),
                 pg_temp.exec52('public.queue_create_guest_visit(uuid, uuid, text, uuid, uuid, boolean, uuid, uuid, uuid)'))),
  'overloads=1 definer=true config={"search_path=\"\""} execute={service_role}',
  '0052: queue_create_guest_visit: one overload, definer, search_path '''', EXECUTE service_role only');

-- ACLs restated (6) ------------------------------------------------------------------------------------------------
select is(format('execute={%s}', pg_temp.exec52(x.sig)), format('execute={%s}', x.want),
  format('0052: ACL restated %s: EXECUTE %s', x.sig, case when x.want = '' then 'for nobody (PUBLIC, anon, authenticated, service_role)' else 'service_role only' end))
  from (values (1, 'public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)', 'service_role'),
               (2, 'public.queue_refund_visit(uuid, uuid, text, uuid, text)', 'service_role'),
               (3, 'private.close_stale_visits()', ''),
               (4, 'private.visits_check_complete()', ''),
               (5, 'private.orders_before_insert()', ''),
               (6, 'private.visits_before_update()', '')) as x(i, sig, want)
 order by x.i;

-- the three views: security_invoker + privileges (3) -----------------------------------------------------------------
select is(
  (select format('kind=%s security_invoker=%s public={%s} anon={%s} authenticated={%s} service_role={%s}',
                 coalesce((select c.relkind::text from pg_class c where c.oid = to_regclass('public.' || x.v)), 'missing'),
                 coalesce((select ('security_invoker=true' = any (coalesce(c.reloptions, '{}')))::text
                             from pg_class c where c.oid = to_regclass('public.' || x.v)), 'missing'),
                 pg_temp.priv52('public.' || x.v, 'public'), pg_temp.priv52('public.' || x.v, 'anon'),
                 pg_temp.priv52('public.' || x.v, 'authenticated'), pg_temp.priv52('public.' || x.v, 'service_role'))),
  'kind=v security_invoker=true public={} anon={} authenticated={SELECT} service_role={SELECT}',
  format('0052: %s security_invoker, SELECT authenticated + service_role only', x.v))
  from (values (1, 'staff_queue'), (2, 'staff_unserved_visits'), (3, 'console_audit_events')) as x(i, v)
 order by x.i;

-- <view>.visit_kind (3) --------------------------------------------------------------------------------------------
select is(
  coalesce((select format('attnum=%s last=%s type=%s', a.attnum,
                          (a.attnum = (select max(b.attnum) from pg_attribute b
                                        where b.attrelid = a.attrelid and b.attnum > 0 and not b.attisdropped))::text,
                          regexp_replace(format_type(a.atttypid, a.atttypmod), '^public\.', ''))
              from pg_attribute a
             where a.attrelid = to_regclass('public.' || x.v) and a.attname = 'visit_kind' and not a.attisdropped),
           '<no column>'),
  format('attnum=%s last=%s type=visit_kind', x.n, (x.v = 'console_audit_events')::text),
  format('0052: %s.visit_kind has type visit_kind (column %s%s)', x.v, x.n, case when x.v = 'console_audit_events' then ', the last' else ', 10 appends ice_label after it' end))
  from (values (1, 'staff_queue', 24), (2, 'staff_unserved_visits', 24), (3, 'console_audit_events', 19)) as x(i, v, n)
 order by x.i;

-- visit_kind USAGE (1) ---------------------------------------------------------------------------------------------
select is(
  case when to_regtype('public.visit_kind') is null then 'missing'
       else format('authenticated=%s service_role=%s',
                   has_type_privilege('authenticated', to_regtype('public.visit_kind'), 'USAGE')::text,
                   has_type_privilege('service_role', to_regtype('public.visit_kind'), 'USAGE')::text) end,
  'authenticated=true service_role=true',
  '0052: visit_kind USAGE for authenticated and service_role');

select * from finish();
rollback;
