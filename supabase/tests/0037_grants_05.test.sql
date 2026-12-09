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
--   later parts (A7 platform_settings, A9–A13 functions) are appended at the end, each with its own cases.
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
begin;
create extension if not exists pgtap with schema extensions;
select plan(34);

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
  array['private.credit_ledger_before_insert', 'private.credit_ledger_refund_complete',
        'private.credit_ledger_reserved_types', 'private.history_immutable'],
  'coverage guard: the trigger functions on credit_ledger are exactly the 4 covered by 0037 part 2 / 0022');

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
select is(
  array(select distinct p.proname::text from pg_proc p
         where p.pronamespace = 'private'::regnamespace and has_function_privilege('authenticated', p.oid, 'EXECUTE')
         order by 1),
  array['can_reset_pin', 'has_center_role', 'is_platform_admin', 'my_center_ids', 'my_member_center_ids',
        'pin_change_pending', 'queue_member_name', 'visible_profile_ids', 'visit_refunded'],
  'private EXECUTE set for authenticated = the 04 set + exactly queue_member_name, visit_refunded');

-- view coverage guard (1): every public view over visits, orders or menu_items has its privileges checked in a
-- grants file (0028: ledger_history, my_visits; 0037 part 3: staff_queue, staff_unserved_visits, my_visits re-stated)
select is(
  array(select distinct v.relname::text collate "C"
          from pg_rewrite rw
          join pg_class v on v.oid = rw.ev_class
          join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = rw.oid and d.refclassid = 'pg_class'::regclass
          join pg_class t on t.oid = d.refobjid
         where v.relnamespace = 'public'::regnamespace and v.relkind in ('v', 'm') and v.oid <> t.oid
           and t.relnamespace = 'public'::regnamespace and t.relname in ('menu_items', 'visits', 'orders')
         order by 1),
  array['ledger_history', 'my_visits', 'staff_queue', 'staff_unserved_visits'],
  'coverage guard: the public views over visits/orders/menu_items are exactly the 4 whose privileges 0028 / 0037 check');

select * from finish();
rollback;
