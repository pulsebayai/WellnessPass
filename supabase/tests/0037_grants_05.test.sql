-- 05 grants (spec Data model → "M1–M3 grants summary"; D-14, D-24, A-37; architect I-6). Built up across steps
-- (P-9: each part covers the objects of its step, so no new object is ever uncovered):
--   part 1 (A4, this part): type visit_end_reason USAGE for authenticated + service_role; the trigger functions of
--     the state machine (new private.visit_state_check, and the three create-or-replaced 04 functions
--     orders_before_insert, orders_before_update, visits_before_update) have NO EXECUTE for PUBLIC, anon,
--     authenticated AND service_role (I-6: definer callers and triggers run as owner); visit_state_check returns
--     trigger, is SECURITY INVOKER, search_path ''; coverage guard: the set of functions behind the triggers on
--     visits and orders is exactly the checked set (+ the 03/04 ones 0028 already covers); 0 new sequences.
--   part 2 (A5): the new trigger function private.credit_ledger_refund_complete() has NO EXECUTE for PUBLIC, anon,
--     authenticated AND service_role (I-6) and is a SECURITY INVOKER plpgsql trigger function with search_path '';
--     the create-or-replaced credit_ledger_reserved_types() keeps no EXECUTE for the four (guard); coverage guard:
--     the set of functions behind the triggers on credit_ledger is exactly the checked set (+ 03 ones).
--   part 3 (A6): the views staff_queue, staff_unserved_visits (new) and my_visits (re-stated): anon nothing,
--     authenticated and service_role SELECT only (table_privs_are); the D-24 helpers private.queue_member_name(uuid)
--     and private.visit_refunded(uuid): EXECUTE for authenticated and service_role, none for anon and PUBLIC, and
--     their attributes (language sql, STABLE, SECURITY DEFINER, search_path ''); the private authenticated EXECUTE
--     set = the 04 set + exactly these two (AC-20); coverage guard: every public view over visits/orders/menu_items
--     has its table privileges checked here (A6) or in 0028 (04 views).
--   part 4 (A7; D-59, AC-19b, AC-20; architect I-6): table platform_settings: table_privs_are anon {}, authenticated
--     {} (column grant only), service_role {SELECT}; column privileges (SELECT/INSERT/UPDATE/REFERENCES per column):
--     anon none, authenticated SELECT on exactly the 3 value columns, service_role SELECT on every column and nothing
--     else; public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer): EXECUTE service_role only
--     (none for PUBLIC, anon, authenticated) and its attributes (returns jsonb, plpgsql, SECURITY DEFINER,
--     search_path ''); private.platform_settings_guard(): no EXECUTE for PUBLIC, anon, authenticated, service_role.
--   part 5 (A8; spec M1–M3 grants summary; D-22): public.queue_advance_order(uuid, uuid, text, uuid,
--     public.order_state) and public.member_complete_tea(uuid, uuid, text, uuid): EXECUTE service_role only (none for
--     PUBLIC, anon, authenticated) and their attributes (returns jsonb, plpgsql, SECURITY DEFINER, search_path '').
--   part 6 (A9; spec M1–M3 grants summary; I-6): public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)
--     and public.queue_refund_visit(uuid, uuid, text, uuid, text): EXECUTE service_role only (none for PUBLIC, anon,
--     authenticated) and their attributes (returns jsonb, plpgsql, SECURITY DEFINER, search_path ''); private.close_visit
--     (uuid, public.visit_end_reason): NO EXECUTE for PUBLIC, anon, authenticated AND service_role (definer callers
--     run as owner) and its attributes (returns jsonb, plpgsql, SECURITY DEFINER, search_path ''); the D-11 replacement
--     of private.credit_ledger_refund_complete() keeps no EXECUTE for the four (guard; part 2 also pins it).
--   part 7 (A10; spec M1–M3 grants summary; I-6): private.day_close_visit(uuid, text): NO EXECUTE for PUBLIC, anon,
--     authenticated AND service_role (definer callers and pg_cron run as owner) and its attributes (returns void,
--     plpgsql, SECURITY DEFINER, search_path ''); public.member_check_in (create-or-replaced in A10, "same signature
--     and grants"): EXECUTE service_role only (none for PUBLIC, anon, authenticated) and its 04 attributes (guards).
--   part 8 (A11; spec M1–M3 grants summary; AC-19): public.tv_board(text): EXECUTE service_role and, from 06-M1
--     (06 existing-test change #2, owner 11 Dec decision 3; D-60), anon (none for PUBLIC, authenticated) and its
--     attributes (returns SETOF record (TABLE), language sql, STABLE, SECURITY DEFINER, search_path ''; unchanged).
--   part 9 (A13; spec M1–M3 grants summary; I-6): private.close_stale_visits(): NO EXECUTE for PUBLIC, anon,
--     authenticated AND service_role (pg_cron runs it as the owner) and its attributes (returns integer, not setof,
--     plpgsql, SECURITY DEFINER, search_path '').
--   part 10 (05 T10 fix T1b, issue #82; t10-fix.md §4, §6, §10; D-24, D-56 amended): the set-returning D-24 helper
--     private.queue_visit_extras(boolean): EXECUTE for authenticated and service_role, none for anon and PUBLIC;
--     attributes (result TABLE(visit_id uuid, member_name text, refunded boolean), language sql, STABLE, SECURITY
--     DEFINER, proconfig exactly search_path '', prorows 200); its body filters centers in the array form
--     `center_id = any (array(select private.my_center_ids('{staff,center_admin}')))` and never `in (select
--     private.my_center_ids` (T0 verdict §10); exactly one overload; guard: staff_queue and staff_unserved_visits
--     keep security_invoker=true after M4's create or replace.
-- Runs as the migration owner (postgres). No fixture rows needed.
-- No case aborts the file (tester A-5): every new object is resolved with to_regtype / to_regprocedure, so a
-- missing object is one not-ok line.
-- Red before A4 (05 M1 part 1): type USAGE not ok ×2 (to_regtype('public.visit_end_reason') is null);
-- visit_state_check EXECUTE not ok, its attribute case not ok; coverage guard not ok (no visit_state_check
-- trigger). Guards (ok before A4 as well): the three replaced 04 trigger functions already have no EXECUTE for
-- PUBLIC, anon, authenticated, service_role (create or replace keeps the ACL); the sequence guard.
-- Red before A5 (part 2): credit_ledger_refund_complete EXECUTE not ok (to_regprocedure is null), its attribute
-- case not ok, credit_ledger coverage guard not ok (no credit_ledger_refund_complete trigger). Guard (ok before A5):
-- credit_ledger_reserved_types has no EXECUTE for the four.
-- Red before A6 (part 3; CI db): table_privs_are on staff_queue and staff_unserved_visits not ok ×6 ("Table
-- public.staff_queue does not exist"); the two helpers' EXECUTE and attribute cases not ok (to_regprocedure is null);
-- the private EXECUTE set not ok (have 7 names, want 9); the view coverage guard not ok (staff_queue,
-- staff_unserved_visits missing). Guards (ok before A6): my_visits table privileges ×3.
-- Red before A7 (part 4; CI db): table_privs_are on platform_settings not ok ×3 ("Table public.platform_settings
-- does not exist"); column privileges not ok ×3 (exists=f); admin_set_platform_settings EXECUTE ×2 and attributes not
-- ok (to_regprocedure is null); platform_settings_guard not ok (to_regprocedure is null). No guard in part 4.
-- Red before A8 (part 5; CI db): all 6 lines not ok (to_regprocedure is null for both functions). No guard in part 5.
-- Red before A9 (part 6; CI db): the 8 function lines not ok (to_regprocedure is null for the three functions).
-- Guard (ok before A9): credit_ledger_refund_complete has no EXECUTE for the four.
-- Red before A10 (part 7; CI db): the 2 day_close_visit lines not ok (to_regprocedure is null). Guards (ok before
-- A10): the 2 member_check_in lines.
-- Red before A11 (part 8; CI db): both tv_board lines not ok (to_regprocedure('public.tv_board(text)') is null). No
-- guard in part 8.
-- Red before A13 (part 9; CI db): both close_stale_visits lines not ok (to_regprocedure('private.close_stale_visits()')
-- is null; the attribute line gets null). No guard in part 9.
-- Red before T2 (part 10, 05-M4 missing; CI db): the 7 queue_visit_extras lines not ok (to_regprocedure null; the
-- attribute and body lines get null, the overload count is 0) and the part 3 private EXECUTE set (#26: have 9 names,
-- want 10). Guards (ok before T2): the 2 security_invoker lines.
begin;
create extension if not exists pgtap with schema extensions;
select plan(82);

create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE')
$$;

-- part 1 (A4) ------------------------------------------------------------------------------------------------------

-- type USAGE (2): visit_end_reason for authenticated and service_role (spec M1 types)
select ok(to_regtype('public.visit_end_reason') is not null
          and has_type_privilege(r, to_regtype('public.visit_end_reason'), 'USAGE'),
  format('%s has USAGE on public.visit_end_reason', r))
  from unnest(array['authenticated', 'service_role']) with ordinality as x(r, i)
 order by i;

-- trigger functions (4): exist; no EXECUTE for PUBLIC, anon, authenticated, service_role (I-6)
select ok(
  to_regprocedure(f) is not null
  and not pg_temp.public_execute(to_regprocedure(f))
  and not has_function_privilege('anon', to_regprocedure(f), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
  and not has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE'),
  format('%s exists; no EXECUTE for PUBLIC, anon, authenticated, service_role (I-6)', f))
  from unnest(array['private.visit_state_check()', 'private.orders_before_insert()',
                    'private.orders_before_update()', 'private.visits_before_update()']) with ordinality as x(f, i)
 order by i;

-- visit_state_check attributes (1): spec M1 trigger functions (plpgsql, security invoker, search_path '')
select is(
  (select format('returns=%s secdef=%s search_path_empty=%s lang=%s', p.prorettype::regtype, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false), l.lanname)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('private.visit_state_check()')),
  'returns=trigger secdef=f search_path_empty=t lang=plpgsql',
  'private.visit_state_check() returns trigger, is SECURITY INVOKER, plpgsql and sets search_path ''''');

-- coverage guard (1): every function behind a (non-internal) trigger on visits or orders is checked here or in
-- 0028 (history_immutable: 03/0022; visits_check_complete: 0028 A4); a new trigger function fails this line
select is(
  array(select x.f from (select distinct t.tgfoid::regproc::text as f
                           from pg_trigger t
                          where t.tgrelid in ('public.visits'::regclass, 'public.orders'::regclass)
                            and not t.tgisinternal) x
         order by x.f collate "C"),
  array['private.history_immutable', 'private.orders_before_insert', 'private.orders_before_update',
        'private.visit_state_check', 'private.visits_before_update', 'private.visits_check_complete'],
  'coverage guard: the trigger functions on visits and orders are exactly the 6 covered by 0037 part 1 / 0028');

-- 0 new sequences (1): 05 creates none (spec Data model; A-37 has nothing to revoke; 0013 still runs) — guard
select is(
  array(select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where c.relkind = 'S' and n.nspname in ('public', 'private')
         order by (n.nspname || '.' || c.relname) collate "C"),
  array['public.audit_events_id_seq'],
  'guard: 0 new sequences — the only sequence in public/private is still the 02 audit_events_id_seq');

-- part 2 (A5) ------------------------------------------------------------------------------------------------------

-- trigger functions (2): exist; no EXECUTE for PUBLIC, anon, authenticated, service_role (I-6)
select ok(
  to_regprocedure(f) is not null
  and not pg_temp.public_execute(to_regprocedure(f))
  and not has_function_privilege('anon', to_regprocedure(f), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
  and not has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE'),
  format('%s exists; no EXECUTE for PUBLIC, anon, authenticated, service_role (I-6)', f))
  from unnest(array['private.credit_ledger_refund_complete()', 'private.credit_ledger_reserved_types()'])
       with ordinality as x(f, i)
 order by i;

-- credit_ledger_refund_complete attributes (1): spec M1 trigger functions (plpgsql, security invoker, search_path '')
select is(
  (select format('returns=%s secdef=%s search_path_empty=%s lang=%s', p.prorettype::regtype, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false), l.lanname)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('private.credit_ledger_refund_complete()')),
  'returns=trigger secdef=f search_path_empty=t lang=plpgsql',
  'private.credit_ledger_refund_complete() returns trigger, is SECURITY INVOKER, plpgsql and sets search_path ''''');

-- coverage guard (1): every function behind a (non-internal) trigger on credit_ledger is checked here or in 0022
-- (history_immutable, credit_ledger_before_insert); a new trigger function fails this line
select is(
  array(select x.f from (select distinct t.tgfoid::regproc::text as f
                           from pg_trigger t
                          where t.tgrelid = 'public.credit_ledger'::regclass and not t.tgisinternal) x
         order by x.f collate "C"),
  array['private.credit_ledger_adjustment_complete', 'private.credit_ledger_before_insert',
        'private.credit_ledger_refund_complete', 'private.credit_ledger_reserved_types', 'private.history_immutable'],
  'coverage guard: the trigger functions on credit_ledger are exactly the 5 covered by 0037 part 2 / 0022 / 0047');

-- part 3 (A6) ------------------------------------------------------------------------------------------------------

-- view privileges (9): anon nothing; authenticated and service_role SELECT only (spec M1–M3 grants summary)
select table_privs_are('public', v, r, case when r = 'anon' then '{}'::text[] else array['SELECT'] end,
    format('%s holds %s on %s', r, case when r = 'anon' then 'nothing' else 'SELECT only' end, v))
  from unnest(array['staff_queue', 'staff_unserved_visits', 'my_visits']) with ordinality as a(v, vi)
 cross join unnest(array['anon', 'authenticated', 'service_role']) with ordinality as b(r, ri)
 order by vi, ri;

-- D-24 helpers (8): EXECUTE authenticated + service_role; none for anon and PUBLIC
select ok(to_regprocedure(f) is not null and has_function_privilege(r, to_regprocedure(f), 'EXECUTE'),
  format('%s exists; %s has EXECUTE (D-24)', f, r))
  from unnest(array['private.queue_member_name(uuid)', 'private.visit_refunded(uuid)']) with ordinality as x(f, i)
 cross join unnest(array['authenticated', 'service_role']) with ordinality as y(r, j)
 order by i, j;
select ok(to_regprocedure(f) is not null and not has_function_privilege('anon', to_regprocedure(f), 'EXECUTE'),
  format('%s exists; anon has no EXECUTE', f))
  from unnest(array['private.queue_member_name(uuid)', 'private.visit_refunded(uuid)']) with ordinality as x(f, i)
 order by i;
select ok(to_regprocedure(f) is not null and not pg_temp.public_execute(to_regprocedure(f)),
  format('%s exists; PUBLIC has no EXECUTE', f))
  from unnest(array['private.queue_member_name(uuid)', 'private.visit_refunded(uuid)']) with ordinality as x(f, i)
 order by i;

-- helper attributes (2): spec M1 helpers (language sql, STABLE, SECURITY DEFINER, search_path '')
select is(
  (select format('returns=%s lang=%s volatile=%s secdef=%s search_path_empty=%s', p.prorettype::regtype, l.lanname,
                 p.provolatile, p.prosecdef, coalesce(p.proconfig @> array['search_path=""'], false))
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure(f)),
  format('returns=%s lang=sql volatile=s secdef=t search_path_empty=t', rt),
  format('%s returns %s, language sql, STABLE, SECURITY DEFINER, search_path ''''', f, rt))
  from (values (1, 'private.queue_member_name(uuid)', 'text'), (2, 'private.visit_refunded(uuid)', 'boolean')) as x(i, f, rt)
 order by i;

-- private EXECUTE set for authenticated (1): the 04 set + exactly the two helpers (AC-20; D-24 extended)
-- 05 T10 fix contract change #26 (#82): + queue_visit_extras (05-M4, D-24 extended); still exact.
select is(
  array(select distinct p.proname::text from pg_proc p
         where p.pronamespace = 'private'::regnamespace and has_function_privilege('authenticated', p.oid, 'EXECUTE')
         order by 1),
  array['can_reset_pin', 'has_center_role', 'is_platform_admin', 'my_center_ids', 'my_member_center_ids',
        'pin_change_pending', 'queue_member_name', 'queue_staff_names', 'queue_visit_extras', 'visible_profile_ids',
        'visit_refunded'],
  'private EXECUTE set for authenticated = the 04 set + exactly queue_member_name, visit_refunded, queue_visit_extras + 11 queue_staff_names (E-8)');

-- view coverage guard (1): every public view over visits, orders or menu_items has its privileges checked in a
-- grants file (0028: ledger_history, my_visits; 0037 part 3: staff_queue, staff_unserved_visits, my_visits re-stated;
-- 0047: console_audit_events — 07 §9 #10, ruled by the owner 12 Dec 11:32, still exact)
select is(
  array(select distinct v.relname::text collate "C"
          from pg_rewrite rw
          join pg_class v on v.oid = rw.ev_class
          join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = rw.oid and d.refclassid = 'pg_class'::regclass
          join pg_class t on t.oid = d.refobjid
         where v.relnamespace = 'public'::regnamespace and v.relkind in ('v', 'm') and v.oid <> t.oid
           and t.relnamespace = 'public'::regnamespace and t.relname in ('menu_items', 'visits', 'orders')
         order by 1),
  array['console_audit_events', 'ledger_history', 'my_visits', 'staff_queue', 'staff_unserved_visits'],
  'coverage guard: the public views over visits/orders/menu_items are exactly the 5 whose privileges 0028 / 0037 / 0047 check');

-- part 4 (A7) ------------------------------------------------------------------------------------------------------

-- table privileges (3): anon nothing; authenticated nothing at table level (column grant only); service_role SELECT
-- (spec M1 platform settings; architect I-6)
select table_privs_are('public', 'platform_settings', r, p,
    format('%s holds %s on platform_settings (table level)', r, d))
  from (values (1, 'anon', '{}'::text[], 'nothing'),
               (2, 'authenticated', '{}'::text[], 'nothing (column grant only)'),
               (3, 'service_role', array['SELECT'], 'SELECT only')) as x(i, r, p, d)
 order by i;

-- column privileges (3): every (privilege, column) pair a role holds on platform_settings, in column order
create function pg_temp.col_privs(p_role text) returns text language sql stable as $$
  select format('exists=%s privs=%s', to_regclass('public.platform_settings') is not null,
    coalesce((select string_agg(pr || ':' || a.attname, ',' order by a.attnum, pr collate "C")
                from pg_attribute a
               cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) as u(pr)
               where a.attrelid = to_regclass('public.platform_settings') and a.attnum > 0 and not a.attisdropped
                 and has_column_privilege(p_role, a.attrelid, a.attnum, pr)), ''))
$$;
select is(pg_temp.col_privs('anon'), 'exists=t privs=',
  'platform_settings columns: anon holds no column privilege');
select is(pg_temp.col_privs('authenticated'),
  'exists=t privs=SELECT:staff_poll_interval_ms,SELECT:tv_poll_interval_ms,SELECT:tv_served_linger_s',
  'platform_settings columns: authenticated SELECT on exactly the 3 value columns (no id, updated_at, updated_by; no write)');
select is(pg_temp.col_privs('service_role'),
  'exists=t privs=SELECT:id,SELECT:staff_poll_interval_ms,SELECT:tv_poll_interval_ms,SELECT:tv_served_linger_s,'
  'SELECT:updated_at,SELECT:updated_by',
  'platform_settings columns: service_role SELECT on every column, no INSERT/UPDATE/REFERENCES');

-- admin_set_platform_settings (3): EXECUTE service_role only; attributes (02-pattern definer)
select ok(to_regprocedure('public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer)') is not null
          and has_function_privilege('service_role',
                to_regprocedure('public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer)'), 'EXECUTE'),
  'public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer) exists; service_role has EXECUTE');
select ok(to_regprocedure('public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer)') is not null
          and not pg_temp.public_execute(
                to_regprocedure('public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer)'))
          and not has_function_privilege('anon',
                to_regprocedure('public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer)'), 'EXECUTE')
          and not has_function_privilege('authenticated',
                to_regprocedure('public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer)'), 'EXECUTE'),
  'public.admin_set_platform_settings exists; no EXECUTE for PUBLIC, anon, authenticated');
select is(
  (select format('returns=%s lang=%s secdef=%s search_path_empty=%s', p.prorettype::regtype, l.lanname, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false))
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('public.admin_set_platform_settings(uuid, uuid, text, integer, integer, integer)')),
  'returns=jsonb lang=plpgsql secdef=t search_path_empty=t',
  'public.admin_set_platform_settings returns jsonb, plpgsql, SECURITY DEFINER, search_path ''''');

-- platform_settings_guard (1): trigger function; no EXECUTE for PUBLIC, anon, authenticated, service_role (I-6)
select ok(
  to_regprocedure('private.platform_settings_guard()') is not null
  and not pg_temp.public_execute(to_regprocedure('private.platform_settings_guard()'))
  and not has_function_privilege('anon', to_regprocedure('private.platform_settings_guard()'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('private.platform_settings_guard()'), 'EXECUTE')
  and not has_function_privilege('service_role', to_regprocedure('private.platform_settings_guard()'), 'EXECUTE'),
  'private.platform_settings_guard() exists; no EXECUTE for PUBLIC, anon, authenticated, service_role (I-6)');

-- part 5 (A8) ------------------------------------------------------------------------------------------------------

-- queue_advance_order, member_complete_tea (+ 11 A5 E-8/I-5: queue_start_order; + 11 A6 E-8/I-5: queue_take_over_order)
-- (12): EXECUTE service_role only;
-- attributes (02-pattern definer)
select ok(to_regprocedure(f) is not null and has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE'),
  format('%s exists; service_role has EXECUTE', f))
  from unnest(array['public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)',
                    'public.member_complete_tea(uuid, uuid, text, uuid)',
                    'public.queue_start_order(uuid, uuid, text, uuid)',
                    'public.queue_take_over_order(uuid, uuid, text, uuid, uuid)']) with ordinality as x(f, i)
 order by i;
select ok(to_regprocedure(f) is not null
          and not pg_temp.public_execute(to_regprocedure(f))
          and not has_function_privilege('anon', to_regprocedure(f), 'EXECUTE')
          and not has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE'),
  format('%s exists; no EXECUTE for PUBLIC, anon, authenticated', f))
  from unnest(array['public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)',
                    'public.member_complete_tea(uuid, uuid, text, uuid)',
                    'public.queue_start_order(uuid, uuid, text, uuid)',
                    'public.queue_take_over_order(uuid, uuid, text, uuid, uuid)']) with ordinality as x(f, i)
 order by i;
select is(
  (select format('returns=%s lang=%s secdef=%s search_path_empty=%s', p.prorettype::regtype, l.lanname, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false))
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure(f)),
  'returns=jsonb lang=plpgsql secdef=t search_path_empty=t',
  format('%s returns jsonb, plpgsql, SECURITY DEFINER, search_path ''''', f))
  from unnest(array['public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)',
                    'public.member_complete_tea(uuid, uuid, text, uuid)',
                    'public.queue_start_order(uuid, uuid, text, uuid)',
                    'public.queue_take_over_order(uuid, uuid, text, uuid, uuid)']) with ordinality as x(f, i)
 order by i;

-- part 6 (A9) ------------------------------------------------------------------------------------------------------

-- queue_cancel_visit, queue_refund_visit (6): EXECUTE service_role only; attributes (02-pattern definer)
select ok(to_regprocedure(f) is not null and has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE'),
  format('%s exists; service_role has EXECUTE', f))
  from unnest(array['public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)',
                    'public.queue_refund_visit(uuid, uuid, text, uuid, text)']) with ordinality as x(f, i)
 order by i;
select ok(to_regprocedure(f) is not null
          and not pg_temp.public_execute(to_regprocedure(f))
          and not has_function_privilege('anon', to_regprocedure(f), 'EXECUTE')
          and not has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE'),
  format('%s exists; no EXECUTE for PUBLIC, anon, authenticated', f))
  from unnest(array['public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)',
                    'public.queue_refund_visit(uuid, uuid, text, uuid, text)']) with ordinality as x(f, i)
 order by i;
select is(
  (select format('returns=%s lang=%s secdef=%s search_path_empty=%s', p.prorettype::regtype, l.lanname, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false))
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure(f)),
  'returns=jsonb lang=plpgsql secdef=t search_path_empty=t',
  format('%s returns jsonb, plpgsql, SECURITY DEFINER, search_path ''''', f))
  from unnest(array['public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)',
                    'public.queue_refund_visit(uuid, uuid, text, uuid, text)']) with ordinality as x(f, i)
 order by i;

-- private.close_visit (2): no EXECUTE for the four (I-6); attributes
select ok(
  to_regprocedure('private.close_visit(uuid, public.visit_end_reason)') is not null
  and not pg_temp.public_execute(to_regprocedure('private.close_visit(uuid, public.visit_end_reason)'))
  and not has_function_privilege('anon', to_regprocedure('private.close_visit(uuid, public.visit_end_reason)'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('private.close_visit(uuid, public.visit_end_reason)'), 'EXECUTE')
  and not has_function_privilege('service_role', to_regprocedure('private.close_visit(uuid, public.visit_end_reason)'), 'EXECUTE'),
  'private.close_visit(uuid, public.visit_end_reason) exists; no EXECUTE for PUBLIC, anon, authenticated, service_role (I-6)');
select is(
  (select format('returns=%s lang=%s secdef=%s search_path_empty=%s', p.prorettype::regtype, l.lanname, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false))
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('private.close_visit(uuid, public.visit_end_reason)')),
  'returns=jsonb lang=plpgsql secdef=t search_path_empty=t',
  'private.close_visit(uuid, public.visit_end_reason) returns jsonb, plpgsql, SECURITY DEFINER, search_path ''''');

-- D-11 guard (1): the replaced credit_ledger_refund_complete() keeps no EXECUTE for the four
select ok(
  to_regprocedure('private.credit_ledger_refund_complete()') is not null
  and not pg_temp.public_execute(to_regprocedure('private.credit_ledger_refund_complete()'))
  and not has_function_privilege('anon', to_regprocedure('private.credit_ledger_refund_complete()'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('private.credit_ledger_refund_complete()'), 'EXECUTE')
  and not has_function_privilege('service_role', to_regprocedure('private.credit_ledger_refund_complete()'), 'EXECUTE'),
  'guard (D-11): private.credit_ledger_refund_complete() still has no EXECUTE for PUBLIC, anon, authenticated, service_role');

-- part 7 (A10) -----------------------------------------------------------------------------------------------------

-- private.day_close_visit (2): no EXECUTE for the four (I-6); attributes
select ok(
  to_regprocedure('private.day_close_visit(uuid, text)') is not null
  and not pg_temp.public_execute(to_regprocedure('private.day_close_visit(uuid, text)'))
  and not has_function_privilege('anon', to_regprocedure('private.day_close_visit(uuid, text)'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('private.day_close_visit(uuid, text)'), 'EXECUTE')
  and not has_function_privilege('service_role', to_regprocedure('private.day_close_visit(uuid, text)'), 'EXECUTE'),
  'private.day_close_visit(uuid, text) exists; no EXECUTE for PUBLIC, anon, authenticated, service_role (I-6)');
select is(
  (select format('returns=%s lang=%s secdef=%s search_path_empty=%s', p.prorettype::regtype, l.lanname, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false))
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('private.day_close_visit(uuid, text)')),
  'returns=void lang=plpgsql secdef=t search_path_empty=t',
  'private.day_close_visit(uuid, text) returns void, plpgsql, SECURITY DEFINER, search_path ''''');

-- public.member_check_in (2, guards): grants and attributes unchanged by the A10 create or replace
select ok(
  to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)') is not null
  and has_function_privilege('service_role', to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)'), 'EXECUTE')
  and not pg_temp.public_execute(to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)'))
  and not has_function_privilege('anon', to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)'), 'EXECUTE'),
  'guard: public.member_check_in keeps EXECUTE for service_role only (none for PUBLIC, anon, authenticated)');
select is(
  (select format('returns=%s lang=%s secdef=%s search_path_empty=%s', p.prorettype::regtype, l.lanname, p.prosecdef,
                 coalesce(p.proconfig @> array['search_path=""'], false))
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer, uuid)')),
  'returns=jsonb lang=plpgsql secdef=t search_path_empty=t',
  'guard: public.member_check_in returns jsonb, plpgsql, SECURITY DEFINER, search_path ''''');

-- part 8 (A11) -----------------------------------------------------------------------------------------------------

-- public.tv_board (2): EXECUTE service_role and anon (AC-19: service_role only in 05; 06-M1 adds anon, D-60, 06
-- existing-test change #2; red before 06-M1: anon false); attributes (spec M2: language sql stable security definer;
-- every M2 definer has search_path ''; unchanged)
select ok(
  to_regprocedure('public.tv_board(text)') is not null
  and has_function_privilege('service_role', to_regprocedure('public.tv_board(text)'), 'EXECUTE')
  and not pg_temp.public_execute(to_regprocedure('public.tv_board(text)'))
  and has_function_privilege('anon', to_regprocedure('public.tv_board(text)'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('public.tv_board(text)'), 'EXECUTE'),
  'public.tv_board(text) exists; EXECUTE for service_role and anon (none for PUBLIC, authenticated)');
select is(
  (select format('returns=%s setof=%s lang=%s volatility=%s secdef=%s search_path_empty=%s', p.prorettype::regtype,
                 p.proretset::text, l.lanname, p.provolatile::text, p.prosecdef::text,
                 coalesce(p.proconfig @> array['search_path=""'], false)::text)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('public.tv_board(text)')),
  'returns=record setof=true lang=sql volatility=s secdef=true search_path_empty=true',
  'public.tv_board(text) returns SETOF record (TABLE), language sql, STABLE, SECURITY DEFINER, search_path ''''');

-- part 9 (A13) -----------------------------------------------------------------------------------------------------

-- private.close_stale_visits (2): no EXECUTE for the four (I-6: pg_cron runs it as the owner); attributes (spec M3:
-- returns integer, plpgsql, SECURITY DEFINER, search_path '')
select ok(
  to_regprocedure('private.close_stale_visits()') is not null
  and not pg_temp.public_execute(to_regprocedure('private.close_stale_visits()'))
  and not has_function_privilege('anon', to_regprocedure('private.close_stale_visits()'), 'EXECUTE')
  and not has_function_privilege('authenticated', to_regprocedure('private.close_stale_visits()'), 'EXECUTE')
  and not has_function_privilege('service_role', to_regprocedure('private.close_stale_visits()'), 'EXECUTE'),
  'private.close_stale_visits() exists; no EXECUTE for PUBLIC, anon, authenticated, service_role (I-6)');
select is(
  (select format('returns=%s setof=%s lang=%s secdef=%s search_path_empty=%s', p.prorettype::regtype,
                 p.proretset::text, l.lanname, p.prosecdef::text,
                 coalesce(p.proconfig @> array['search_path=""'], false)::text)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('private.close_stale_visits()')),
  'returns=integer setof=false lang=plpgsql secdef=true search_path_empty=true',
  'private.close_stale_visits() returns integer, plpgsql, SECURITY DEFINER, search_path ''''');

-- part 10 (05 T10 fix, #82; 05-M4) ---------------------------------------------------------------------------------

-- private.queue_visit_extras (4): EXECUTE authenticated + service_role (D-24: the security_invoker views call it as
-- the reader); none for anon and PUBLIC
select ok(to_regprocedure('private.queue_visit_extras(boolean)') is not null
          and has_function_privilege(r, to_regprocedure('private.queue_visit_extras(boolean)'), 'EXECUTE'),
  format('private.queue_visit_extras(boolean) exists; %s has EXECUTE (D-24)', r))
  from unnest(array['authenticated', 'service_role']) with ordinality as x(r, i)
 order by i;
select ok(to_regprocedure('private.queue_visit_extras(boolean)') is not null
          and not has_function_privilege('anon', to_regprocedure('private.queue_visit_extras(boolean)'), 'EXECUTE'),
  'private.queue_visit_extras(boolean) exists; anon has no EXECUTE');
select ok(to_regprocedure('private.queue_visit_extras(boolean)') is not null
          and not pg_temp.public_execute(to_regprocedure('private.queue_visit_extras(boolean)')),
  'private.queue_visit_extras(boolean) exists; PUBLIC has no EXECUTE');

-- attributes (1): t10-fix.md §4 (returns table, language sql stable security definer set search_path = '' rows 200)
select is(
  (select format('result=%s lang=%s volatile=%s secdef=%s config=%s rows=%s', pg_get_function_result(p.oid), l.lanname,
                 p.provolatile::text, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), '<none>'),
                 p.prorows::int)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('private.queue_visit_extras(boolean)')),
  'result=TABLE(visit_id uuid, member_name text, refunded boolean) lang=sql volatile=s secdef=true '
  'config=search_path="" rows=200',
  'private.queue_visit_extras(boolean) returns TABLE(visit_id uuid, member_name text, refunded boolean), language sql, '
  'STABLE, SECURITY DEFINER, only search_path '''', rows 200');

-- body (1): center filter in the array form (InitPlan, once per query; t10-fix.md §10), never `in (select …)`
select is(
  (select format('array_form=%s in_select=%s',
                 (strpos(p.prosrc, 'center_id = any (array(select private.my_center_ids(''{staff,center_admin}'')))') > 0)::text,
                 (strpos(p.prosrc, 'in (select private.my_center_ids') > 0)::text)
     from pg_proc p where p.oid = to_regprocedure('private.queue_visit_extras(boolean)')),
  'array_form=true in_select=false',
  'private.queue_visit_extras body filters centers with center_id = any (array(select private.my_center_ids(''{staff,center_admin}''))), not in (select …)');

-- one overload (1): a second signature would escape the checks above
select is((select count(*)::int from pg_proc p
            where p.pronamespace = 'private'::regnamespace and p.proname = 'queue_visit_extras'), 1,
  'private.queue_visit_extras: exactly one overload');

-- guard (2): M4's create or replace view restates security_invoker (I-7)
select ok(coalesce((select c.reloptions @> array['security_invoker=true'] from pg_class c
                     where c.oid = to_regclass('public.' || v)), false),
  format('guard: pg_class.reloptions of %s still holds security_invoker=true', v))
  from unnest(array['staff_queue', 'staff_unserved_visits']) with ordinality as x(v, i)
 order by i;

select * from finish();
rollback;
