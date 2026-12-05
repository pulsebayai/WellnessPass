-- 04 isolation matrix for the visit family (AC-14). Spec: §Isolation matrix (11 personas + service_role for writes),
-- Data model → M1 RLS/policies/grants; Test strategy §1 row 14. Built up across steps:
--   part 1 (A3, this part): own coverage guard + "INSERT/UPDATE/DELETE/TRUNCATE any 04 table: 42501 for every
--     persona incl. service_role" (3 tables × 4 ops × 12). 0008 (approved change #24, same step) defers menu_items,
--     visits and orders to this file, so from A3 on this file's guard is their only isolation proof.
--   part 2 (A5): one case per spec read cell × 11 personas (menu_items, visits, orders, my_visits,
--     ledger_history.visit_token_no); the guard's required list gains my_visits and ledger_history and its required
--     ops gain SELECT.
--   A6/A7: EXECUTE denied × 11 personas for private.service_day, ops_upsert_menu_item, member_check_in.
-- Fixtures and helpers: test-utils/isolation_prelude_04.psql (loads isolation_prelude_03.psql; +91 90000 030xx,
-- in-transaction, rolled back; H-1). Tests never touch fixture wallets.
-- Red before A3 (M1 part 1): guard (b) is not ok (menu_items, orders, visits missing); then the first matrix
-- statement aborts the file with 42P01 `relation "public.visits" does not exist` (check_denied re-raises a missing
-- relation: structural red, not an isolation result).
begin;
create extension if not exists pgtap with schema extensions;
select plan(149);

\ir test-utils/isolation_prelude_04.psql

-- matrix ---------------------------------------------------------------------------------------------------
create temp table iso_matrix (
  ord int generated always as identity,
  object text not null, op text not null, persona text not null, expected text not null);
create temp table iso_sql (object text not null, op text not null, sql text not null, primary key (object, op));
-- objects this file must cover (guard); kind 'table' or 'view'
create temp table iso_required (object text primary key, kind text not null check (kind in ('table', 'view')));
-- ops the guard requires per kind, and for which personas ('all12' = 11 personas + service_role, 'all11' = 11)
create temp table iso_required_ops (kind text not null, op text not null, personas text not null check (personas in ('all11', 'all12')),
  primary key (kind, op));
-- views or tables over the 04 tables that another file covers (03 ledger family: 0020)
create temp table iso_covered_elsewhere (object text primary key, test_file text not null);
grant select on pg_temp.iso_matrix, pg_temp.iso_sql, pg_temp.iso_required, pg_temp.iso_required_ops,
  pg_temp.iso_covered_elsewhere to public;

insert into pg_temp.iso_required (object, kind) values
  ('menu_items', 'table'),
  ('visits',     'table'),
  ('orders',     'table');

-- A3: writes only (spec row "INSERT/UPDATE/DELETE/TRUNCATE any 04 table | 42501 for every persona incl.
-- service_role"). A5 adds ('table', 'SELECT', 'all11') and ('view', 'SELECT', 'all11').
insert into pg_temp.iso_required_ops (kind, op, personas) values
  ('table', 'INSERT',   'all12'),
  ('table', 'UPDATE',   'all12'),
  ('table', 'DELETE',   'all12'),
  ('table', 'TRUNCATE', 'all12');

insert into pg_temp.iso_covered_elsewhere (object, test_file) values
  ('center_memberships',        '0020_isolation_03.test.sql'),
  ('subscriptions',             '0020_isolation_03.test.sql'),
  ('credit_ledger',             '0020_isolation_03.test.sql'),
  ('credit_ledger_notes',       '0020_isolation_03.test.sql'),
  ('membership_status_changes', '0020_isolation_03.test.sql');

-- "INSERT/UPDATE/DELETE/TRUNCATE any 04 table": 42501 for every persona incl. service_role (writes only in
-- definer functions; spec M1 grants: SELECT only for authenticated and service_role, nothing for anon)
insert into pg_temp.iso_matrix (object, op, persona, expected)
select t, o, p.persona, '42501'
  from unnest(array['visits', 'orders', 'menu_items']) with ordinality as t(t, ti)
 cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as o(o, oi)
 cross join pg_temp.iso_personas_04 p
 order by ti, oi, p.ord;

insert into pg_temp.iso_sql (object, op, sql) values
  ('visits', 'INSERT',   $q$ insert into public.visits (membership_id, user_id, center_id, service_day, token_no, request_id) values (pg_temp.fx('m:M@A'), pg_temp.fx('M'), pg_temp.fx('A'), date '2026-12-06', 1, gen_random_uuid()) $q$),
  ('visits', 'UPDATE',   $q$ update public.visits set status = 'cancelled', ended_at = now() $q$),
  ('visits', 'DELETE',   $q$ delete from public.visits $q$),
  ('visits', 'TRUNCATE', $q$ truncate public.visits cascade $q$),

  ('orders', 'INSERT',   $q$ insert into public.orders (visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, temperature_id, temperature_code, temperature_label) values (gen_random_uuid(), pg_temp.fx('M'), pg_temp.fx('A'), 'tea', 'queued', gen_random_uuid(), 'e2e-iso4-tea', 'E2E Iso4 Tea', gen_random_uuid(), 'e2e-iso4-hot', 'E2E Iso4 Hot') $q$),
  ('orders', 'UPDATE',   $q$ update public.orders set state = 'cancelled', state_changed_at = now() $q$),
  ('orders', 'DELETE',   $q$ delete from public.orders $q$),
  ('orders', 'TRUNCATE', $q$ truncate public.orders $q$),

  ('menu_items', 'INSERT',   $q$ insert into public.menu_items (center_id, kind, code, label) values (pg_temp.fx('A'), 'shake', 'e2e-iso4-x', 'E2E Iso4 X') $q$),
  ('menu_items', 'UPDATE',   $q$ update public.menu_items set is_active = false $q$),
  ('menu_items', 'DELETE',   $q$ delete from public.menu_items $q$),
  ('menu_items', 'TRUNCATE', $q$ truncate public.menu_items cascade $q$);

-- own coverage guard (5) -----------------------------------------------------------------------------------
-- (a) the required list is exactly the three 04 tables 0008 defers here (#24); A5 adds my_visits and ledger_history
select is(
  array(select r.object || ':' || r.kind from pg_temp.iso_required r order by (r.object || ':' || r.kind) collate "C"),
  array['menu_items:table', 'orders:table', 'visits:table'],
  'guard: required = menu_items, visits, orders (deferred by 0008 #24)');
-- (b) each required object exists in public with its kind; tables have RLS on; views are security_invoker
select is(
  array(select r.object from pg_temp.iso_required r
         where not exists (
           select 1 from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relname = r.object
              and ((r.kind = 'table' and c.relkind in ('r', 'p') and c.relrowsecurity)
                   or (r.kind = 'view' and c.relkind = 'v' and coalesce('security_invoker=true' = any(c.reloptions), false))))
         order by r.object collate "C"),
  '{}'::text[],
  'guard: every required object exists (tables with RLS on, views with security_invoker = true); missing listed');
-- (c) every required cell is in the matrix with its SQL: each required op × its personas
select is(
  array(select r.object || ' ' || o.op || ' ' || p.persona
          from pg_temp.iso_required r
          join pg_temp.iso_required_ops o on o.kind = r.kind
          join pg_temp.iso_personas_04 p on (o.personas = 'all12' or p.persona <> 'service_role')
         where not exists (select 1 from pg_temp.iso_matrix m
                            join pg_temp.iso_sql s on s.object = m.object and s.op = m.op
                           where m.object = r.object and m.op = o.op and m.persona = p.persona)
         order by (r.object || ' ' || o.op || ' ' || p.persona) collate "C"),
  '{}'::text[],
  'guard: every required op × persona (writes: 11 personas + service_role) of every 04 table is in the matrix; missing cells listed');
-- (d) any view in public that reads one of the three 04 tables is required here or covered elsewhere
select is(
  array(select distinct v.relname::text collate "C"
          from pg_rewrite rw
          join pg_class v on v.oid = rw.ev_class
          join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = rw.oid and d.refclassid = 'pg_class'::regclass
          join pg_class t on t.oid = d.refobjid
         where v.relnamespace = 'public'::regnamespace and v.relkind in ('v', 'm') and v.oid <> t.oid
           and t.relnamespace = 'public'::regnamespace
           and t.relname in ('menu_items', 'visits', 'orders')
           and v.relname not in (select object from pg_temp.iso_required)
           and v.relname not in (select object from pg_temp.iso_covered_elsewhere)
         order by 1),
  '{}'::text[],
  'guard: every public view over menu_items, visits or orders is in this matrix (or listed as covered elsewhere)');
-- (e) any public table with a foreign key to one of the three 04 tables is required here or covered elsewhere
select is(
  array(select distinct c.conrelid::regclass::text collate "C"
          from pg_constraint c
          join pg_class f on f.oid = c.confrelid
          join pg_class t on t.oid = c.conrelid
         where c.contype = 'f'
           and f.relnamespace = 'public'::regnamespace and f.relname in ('menu_items', 'visits', 'orders')
           and t.relnamespace = 'public'::regnamespace
           and t.relname not in (select object from pg_temp.iso_required)
           and t.relname not in (select object from pg_temp.iso_covered_elsewhere)
         order by 1),
  '{}'::text[],
  'guard: every public table with a foreign key to menu_items, visits or orders is in this matrix (or covered elsewhere)');

-- matrix (144): one statement per object, so a red object still prints its lines ---------------------------
-- visits first: before M1 the file aborts here (42P01 on public.visits)
select * from pg_temp.run_matrix04('visits');       -- 4 × 12
select * from pg_temp.run_matrix04('orders');       -- 4 × 12
select * from pg_temp.run_matrix04('menu_items');   -- 4 × 12
reset role;

select * from finish();
rollback;
