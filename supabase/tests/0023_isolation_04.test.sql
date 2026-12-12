-- 04 isolation matrix for the visit family (AC-14). Spec: §Isolation matrix (11 personas + service_role for writes),
-- Data model → M1 RLS/policies/grants; Test strategy §1 row 14. Built up across steps:
--   part 1 (A3, this part): own coverage guard + "INSERT/UPDATE/DELETE/TRUNCATE any 04 table: 42501 for every
--     persona incl. service_role" (3 tables × 4 ops × 12). 0008 (approved change #24, same step) defers menu_items,
--     visits and orders to this file, so from A3 on this file's guard is their only isolation proof.
--   part 2 (A5, this part too): one case per spec read cell × 11 personas (menu_items, visits, orders, my_visits,
--     ledger_history.visit_token_no; member-only reads, D-49/R-4: S, CA, CB, PA → 0 rows); the guard's required
--     list gains my_visits and ledger_history (views) and its required ops gain SELECT (11 personas); the data
--     come from pg_temp.seed04() (prelude: menus at A, B, C incl. inactive items; one complete visit per member
--     persona incl. paused M2, pending T and MC at inactive C), plus a seed guard.
--   A6/A7: EXECUTE denied × 11 personas for private.service_day, ops_upsert_menu_item, member_check_in.
-- 05 contract changes (owner-approved, 05 step A6; D-49 superseded by D-56): #4 the S/SM/CA/CB/PA read cells of
--   visits, orders and menu_items and the CA/CB/PA ledger_history.visit_token_no cells take the 05 matrix values
--   (staff/admin read their centers' visits, orders and every menu item, platform admins all; visit_token_no filled
--   for CA/CB/PA); every cell still names an exact row set. #13 guard (d): staff_queue and staff_unserved_visits read
--   visits/orders and are covered by 0030 (iso_covered_elsewhere). The member cells (M, MAB, M2, T, MC) and my_visits
--   are unchanged. Red before 05 A6: the changed cells (0 rows, or #null twins, against the 05 values).
-- Fixtures and helpers: test-utils/isolation_prelude_04.psql (loads isolation_prelude_03.psql; +91 90000 030xx,
-- in-transaction, rolled back; H-1). Tests never touch fixture wallets.
-- Red before A3 (M1 part 1): guard (b) is not ok (menu_items, orders, visits missing); then the first matrix
-- statement aborts the file with 42P01 `relation "public.visits" does not exist` (check_denied re-raises a missing
-- relation: structural red, not an isolation result).
-- Red before A5 (A3 + A4 built): guard (b) not ok (my_visits missing); the SELECT cells of visits, orders and
-- menu_items that expect rows are not ok with 0 rows (RLS on, no policy yet), e.g. 'M visits SELECT = {v4:M@A}';
-- then the first my_visits cell aborts the file with 42P01 `relation "public.my_visits" does not exist`
-- (check_rows does not catch a missing relation), so ledger_history's cells do not run.
-- Red before A6 (A5 built): every earlier line ok; the first EXECUTE cell (anon ops_upsert_menu_item, last block)
-- aborts the file with 42883 `function public.ops_upsert_menu_item(uuid, menu_item_kind, text, text, integer,
-- boolean) does not exist` (check_denied re-raises a missing function), so the service_day cells do not run.
-- After A6, anon's service_day cell is 42501 at the schema (anon has no USAGE on private) and every other
-- persona's EXECUTE cell is 42501 at the function (0028 proves both functions exist and the ACLs).
-- Red before A7 (A6 built): every earlier line ok; the first member_check_in cell (anon, last block) aborts the file
-- with 42883 `function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer) does not
-- exist` (check_denied re-raises a missing function).
begin;
create extension if not exists pgtap with schema extensions;
select plan(238);

\ir test-utils/isolation_prelude_04.psql
-- A5: menus + complete visits per persona (owner; H-4: the seed forces visits_complete once and defers it again)
select pg_temp.seed04();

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
-- views or tables over the 04 tables that another file covers (03 ledger family: 0020; 05 staff views: 0030)
create temp table iso_covered_elsewhere (object text primary key, test_file text not null);
grant select on pg_temp.iso_matrix, pg_temp.iso_sql, pg_temp.iso_required, pg_temp.iso_required_ops,
  pg_temp.iso_covered_elsewhere to public;

insert into pg_temp.iso_required (object, kind) values
  ('menu_items',     'table'),
  ('visits',         'table'),
  ('orders',         'table'),
  ('my_visits',      'view'),
  -- A5's ledger_history joins visits, so guard (d) names it; its 03 cells stay in 0020, its token cell is here
  ('ledger_history', 'view');

-- A3: writes (spec row "INSERT/UPDATE/DELETE/TRUNCATE any 04 table | 42501 for every persona incl.
-- service_role"). A5: SELECT for the 11 personas of the spec matrix, on tables and views.
insert into pg_temp.iso_required_ops (kind, op, personas) values
  ('table', 'INSERT',   'all12'),
  ('table', 'UPDATE',   'all12'),
  ('table', 'DELETE',   'all12'),
  ('table', 'TRUNCATE', 'all12'),
  ('table', 'SELECT',   'all11'),
  ('view',  'SELECT',   'all11');

insert into pg_temp.iso_covered_elsewhere (object, test_file) values
  ('center_memberships',        '0020_isolation_03.test.sql'),
  ('subscriptions',             '0020_isolation_03.test.sql'),
  ('credit_ledger',             '0020_isolation_03.test.sql'),
  ('credit_ledger_notes',       '0020_isolation_03.test.sql'),
  ('membership_status_changes', '0020_isolation_03.test.sql'),
  -- 05 contract change #13 (A6): the staff views read visits/orders; their matrix and coverage guard are in 0030
  ('staff_queue',               '0030_isolation_05.test.sql'),
  ('staff_unserved_visits',     '0030_isolation_05.test.sql'),
  -- 07 §9 #9 (ruled by the owner 12 Dec 11:32): console_audit_events (07-M3) reads visits/orders through its left
  -- joins; its matrix and its own coverage guard are in 0041
  ('console_audit_events',      '0041_isolation_07.test.sql');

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

-- A6: "EXECUTE member_check_in, ops_upsert_menu_item, private.service_day | no for every client persona" (spec
-- §Isolation matrix; M2: EXECUTE service_role only). 11 personas (service_role is the grantee, 0028).
insert into pg_temp.iso_sql (object, op, sql) values
  ('ops_upsert_menu_item', 'EXECUTE', $q$ select public.ops_upsert_menu_item(pg_temp.fx('A'), 'shake'::public.menu_item_kind, 'e2e-iso4-x'::text, 'E2E Iso4 X'::text, 1, true) $q$),
  ('service_day',          'EXECUTE', $q$ select private.service_day('Asia/Kolkata'::text, now()) $q$);
insert into pg_temp.iso_matrix (object, op, persona, expected)
select f, 'EXECUTE', p.persona, '42501'
  from unnest(array['ops_upsert_menu_item', 'service_day']) with ordinality as f(f, fi)
 cross join pg_temp.iso_personas_04 p
 where p.persona <> 'service_role'
 order by fi, p.ord;

-- A7: "EXECUTE member_check_in | no for every client persona" (spec §Isolation matrix; M2: service_role only). The
-- call names M's own membership at A with a valid seeded selection, so only the missing EXECUTE can refuse it.
insert into pg_temp.iso_sql (object, op, sql) values
  ('member_check_in', 'EXECUTE', $q$ select public.member_check_in(pg_temp.fx('M'), gen_random_uuid(), repeat('a', 64), 'e2e-iso3-a'::text, null::uuid, true, pg_temp.fx('mi4:A:hot'), pg_temp.fx('mi4:A:shake'), 1000) $q$);
insert into pg_temp.iso_matrix (object, op, persona, expected)
select 'member_check_in', 'EXECUTE', p.persona, '42501'
  from pg_temp.iso_personas_04 p
 where p.persona <> 'service_role'
 order by p.ord;

-- A5: read cells (spec §Isolation matrix; 11 personas, no service_role). Expected labels come from seed04():
--   menu_items  "active@X" = the active items of X (mi4:A:off, mi4:B:off are inactive; C is an inactive center);
--   05 #4: "all@X" = every item of X incl. the inactive one (staff/center admin), PA every item of every center
--   visits/orders/my_visits "own@X" = the persona's own seeded visit(s) at X ("own" for M2: paused, still read);
--   05 #4: visits/orders "all@A" = the 5 seeded A visits (staff/center admin of A), "all@B" = the B visit,
--   PA "all" = all 7 incl. MC's visit at inactive C
--   ledger_history.visit_token_no: one row per seeded debit the persona can read — label e4:<m>:d when
--     visit_token_no = that visit's token, e4:<m>:d#null when it is null (row visible, token hidden),
--     nothing for a wrong token; "0 rows" (S, T, MC) = no debit row at all. 05 #4: CA, CB, PA read the visits of
--     their rows, so their tokens are filled (04 R-4 closed).
insert into pg_temp.iso_sql (object, op, sql) values
  ('visits',         'SELECT', $q$ select id from public.visits $q$),
  ('orders',         'SELECT', $q$ select id from public.orders $q$),
  ('menu_items',     'SELECT', $q$ select id from public.menu_items $q$),
  ('my_visits',      'SELECT', $q$ select visit_id from public.my_visits $q$),
  ('ledger_history', 'SELECT', $q$ select case when h.visit_token_no is null then t.null_id
                                               when h.visit_token_no = t.token_no then h.id end
                                      from public.ledger_history h
                                      join pg_temp.iso04_tokens t on t.entry_id = h.id $q$);

insert into pg_temp.iso_matrix (object, op, persona, expected)
select x.object, 'SELECT', x.persona, x.expected
  from (values
    -- visits SELECT (05 #4): 42501 | own@A | own@A,B | own | all@A | all@A | all@A | all@B | all | 0 | 0
    (1, 'visits', 'anon', '42501'),
    (1, 'visits', 'M',    'v4:M@A'),
    (1, 'visits', 'MAB',  'v4:MAB@A,v4:MAB@B'),
    (1, 'visits', 'M2',   'v4:M2@A'),
    (1, 'visits', 'S',    'v4:M2@A,v4:M@A,v4:MAB@A,v4:SM@A,v4:T@A'),
    (1, 'visits', 'SM',   'v4:M2@A,v4:M@A,v4:MAB@A,v4:SM@A,v4:T@A'),
    (1, 'visits', 'CA',   'v4:M2@A,v4:M@A,v4:MAB@A,v4:SM@A,v4:T@A'),
    (1, 'visits', 'CB',   'v4:MAB@B'),
    (1, 'visits', 'PA',   'v4:M2@A,v4:M@A,v4:MAB@A,v4:MAB@B,v4:MC@C,v4:SM@A,v4:T@A'),
    (1, 'visits', 'T',    ''),
    (1, 'visits', 'MC',   ''),
    -- orders SELECT: same cells as visits (both orders of each visit)
    (2, 'orders', 'anon', '42501'),
    (2, 'orders', 'M',    'o4:M@A:shake,o4:M@A:tea'),
    (2, 'orders', 'MAB',  'o4:MAB@A:shake,o4:MAB@A:tea,o4:MAB@B:shake,o4:MAB@B:tea'),
    (2, 'orders', 'M2',   'o4:M2@A:shake,o4:M2@A:tea'),
    (2, 'orders', 'S',    'o4:M2@A:shake,o4:M2@A:tea,o4:M@A:shake,o4:M@A:tea,o4:MAB@A:shake,o4:MAB@A:tea,o4:SM@A:shake,o4:SM@A:tea,o4:T@A:shake,o4:T@A:tea'),
    (2, 'orders', 'SM',   'o4:M2@A:shake,o4:M2@A:tea,o4:M@A:shake,o4:M@A:tea,o4:MAB@A:shake,o4:MAB@A:tea,o4:SM@A:shake,o4:SM@A:tea,o4:T@A:shake,o4:T@A:tea'),
    (2, 'orders', 'CA',   'o4:M2@A:shake,o4:M2@A:tea,o4:M@A:shake,o4:M@A:tea,o4:MAB@A:shake,o4:MAB@A:tea,o4:SM@A:shake,o4:SM@A:tea,o4:T@A:shake,o4:T@A:tea'),
    (2, 'orders', 'CB',   'o4:MAB@B:shake,o4:MAB@B:tea'),
    (2, 'orders', 'PA',   'o4:M2@A:shake,o4:M2@A:tea,o4:M@A:shake,o4:M@A:tea,o4:MAB@A:shake,o4:MAB@A:tea,o4:MAB@B:shake,o4:MAB@B:tea,o4:MC@C:shake,o4:MC@C:tea,o4:SM@A:shake,o4:SM@A:tea,o4:T@A:shake,o4:T@A:tea'),
    (2, 'orders', 'T',    ''),
    (2, 'orders', 'MC',   ''),
    -- menu_items SELECT (05 #4): 42501 | active@A | active@A,B | active@A | all@A | all@A | all@A | all@B | all | 0 | 0
    (3, 'menu_items', 'anon', '42501'),
    (3, 'menu_items', 'M',    'mi4:A:hot,mi4:A:shake,mi4:A:tea,mi4:A:tea2'),
    (3, 'menu_items', 'MAB',  'mi4:A:hot,mi4:A:shake,mi4:A:tea,mi4:A:tea2,mi4:B:hot,mi4:B:shake,mi4:B:tea'),
    (3, 'menu_items', 'M2',   'mi4:A:hot,mi4:A:shake,mi4:A:tea,mi4:A:tea2'),
    (3, 'menu_items', 'S',    'mi4:A:hot,mi4:A:off,mi4:A:shake,mi4:A:tea,mi4:A:tea2'),
    (3, 'menu_items', 'SM',   'mi4:A:hot,mi4:A:off,mi4:A:shake,mi4:A:tea,mi4:A:tea2'),
    (3, 'menu_items', 'CA',   'mi4:A:hot,mi4:A:off,mi4:A:shake,mi4:A:tea,mi4:A:tea2'),
    (3, 'menu_items', 'CB',   'mi4:B:hot,mi4:B:off,mi4:B:shake,mi4:B:tea'),
    (3, 'menu_items', 'PA',   'mi4:A:hot,mi4:A:off,mi4:A:shake,mi4:A:tea,mi4:A:tea2,mi4:B:hot,mi4:B:off,mi4:B:shake,mi4:B:tea,mi4:C:hot,mi4:C:shake,mi4:C:tea'),
    (3, 'menu_items', 'T',    ''),
    (3, 'menu_items', 'MC',   ''),
    -- my_visits SELECT: 42501 | own@A | own@A,B | own | 0 | own@A | 0 | 0 | 0 | 0 | 0
    (4, 'my_visits', 'anon', '42501'),
    (4, 'my_visits', 'M',    'v4:M@A'),
    (4, 'my_visits', 'MAB',  'v4:MAB@A,v4:MAB@B'),
    (4, 'my_visits', 'M2',   'v4:M2@A'),
    (4, 'my_visits', 'S',    ''),
    (4, 'my_visits', 'SM',   'v4:SM@A'),
    (4, 'my_visits', 'CA',   ''),
    (4, 'my_visits', 'CB',   ''),
    (4, 'my_visits', 'PA',   ''),
    (4, 'my_visits', 'T',    ''),
    (4, 'my_visits', 'MC',   ''),
    -- ledger_history.visit_token_no (05 #4): 42501 | own | own | own | 0 rows | own | A rows filled | B rows filled | filled | 0 | 0
    (5, 'ledger_history', 'anon', '42501'),
    (5, 'ledger_history', 'M',    'e4:M@A:d'),
    (5, 'ledger_history', 'MAB',  'e4:MAB@A:d,e4:MAB@B:d'),
    (5, 'ledger_history', 'M2',   'e4:M2@A:d'),
    (5, 'ledger_history', 'S',    ''),
    (5, 'ledger_history', 'SM',   'e4:SM@A:d'),
    (5, 'ledger_history', 'CA',   'e4:M2@A:d,e4:M@A:d,e4:MAB@A:d,e4:SM@A:d,e4:T@A:d'),
    (5, 'ledger_history', 'CB',   'e4:MAB@B:d'),
    (5, 'ledger_history', 'PA',   'e4:M2@A:d,e4:M@A:d,e4:MAB@A:d,e4:MAB@B:d,e4:MC@C:d,e4:SM@A:d,e4:T@A:d'),
    (5, 'ledger_history', 'T',    ''),
    (5, 'ledger_history', 'MC',   '')
  ) as x(oi, object, persona, expected)
  join pg_temp.iso_personas_04 p on p.persona = x.persona
 order by x.oi, p.ord;

-- own coverage guard (5) -----------------------------------------------------------------------------------
-- (a) the required list is the three 04 tables 0008 defers here (#24) + the two member views of A5
select is(
  array(select r.object || ':' || r.kind from pg_temp.iso_required r order by (r.object || ':' || r.kind) collate "C"),
  array['ledger_history:view', 'menu_items:table', 'my_visits:view', 'orders:table', 'visits:table'],
  'guard: required = menu_items, visits, orders (deferred by 0008 #24) + my_visits, ledger_history (A5)');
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

-- seed guard (1): the seed holds what the read cells rely on (as owner), so an empty seed cannot pass a 0-row cell
select is(
  (select format('visits=%s orders=%s debits=%s menu=%s inactive_menu=%s active_visits=%s',
                 (select count(*) from public.visits where id in (select id from pg_temp.iso_fx where label like 'v4:%')),
                 (select count(*) from public.orders where id in (select id from pg_temp.iso_fx where label like 'o4:%')),
                 (select count(*) from public.credit_ledger where entry_type = 'debit' and visit_id is not null
                     and id in (select entry_id from pg_temp.iso04_tokens)),
                 (select count(*) from public.menu_items where id in (select id from pg_temp.iso_fx where label like 'mi4:%')),
                 (select count(*) from public.menu_items where not is_active and id in (select id from pg_temp.iso_fx where label like 'mi4:%')),
                 (select count(*) from public.visits where status = 'active' and id in (select id from pg_temp.iso_fx where label like 'v4:%')))),
  'visits=7 orders=14 debits=7 menu=12 inactive_menu=2 active_visits=6',
  'seed guard: 7 complete visits (14 orders, 7 debits; 6 active, 1 completed), 12 menu items (2 inactive) as owner');

-- matrix (144 writes + 55 reads + 33 EXECUTE): one statement per object, so a red object still prints its lines -------------
-- visits first: before M1 the file aborts here (42P01 on public.visits)
select * from pg_temp.run_matrix04('visits');          -- 4 × 12 + 11
select * from pg_temp.run_matrix04('orders');          -- 4 × 12 + 11
select * from pg_temp.run_matrix04('menu_items');      -- 4 × 12 + 11
-- views last: before A5 the file aborts at the first my_visits cell (42P01 on public.my_visits)
select * from pg_temp.run_matrix04('my_visits');       -- 11
select * from pg_temp.run_matrix04('ledger_history');  -- 11
-- functions last (A6): before A6 the file aborts at the first ops_upsert_menu_item cell (42883)
select * from pg_temp.run_matrix04('ops_upsert_menu_item');  -- 11
select * from pg_temp.run_matrix04('service_day');           -- 11
-- A7: before A7 the file aborts at the first member_check_in cell (42883)
select * from pg_temp.run_matrix04('member_check_in');       -- 11
reset role;

select * from finish();
rollback;
