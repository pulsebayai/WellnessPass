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
--   later parts (A6 policies/helpers/views, A7 platform_settings, A9–A13 functions) are appended at the end, each
--     with its own cases.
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
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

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

select * from finish();
rollback;
