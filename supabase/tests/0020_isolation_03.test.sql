-- 03 step A4 (M1 part 2): isolation matrix for the ledger family (AC-20, AC-21, AC-22), roster values (AC-24),
-- inactive-center reads (AC-19 read side, D-40). Spec: §Isolation matrix (11 personas), Data model → M1 RLS,
-- helpers, policies, views; Test strategy §1 rows 20–22, 24.
-- 0008 (approved change #2, A3) defers center_memberships, subscriptions, credit_ledger, credit_ledger_notes and
-- membership_status_changes to this file, so this file's own coverage guard is their only isolation proof: it
-- names the five tables and the four 03 views explicitly and fails if any cell (11 personas × SELECT, and for
-- tables × INSERT/UPDATE/DELETE/TRUNCATE) is missing from the matrix.
-- T-2: EXECUTE cases for the new public.admin_* functions are appended when they exist: A5 (the 4 member
-- functions, section at the end of this file), A6 (the 3 ledger functions).
-- Fixtures and helpers: test-utils/isolation_prelude_03.psql (data only). Test data: +91 90000 030xx, rolled back.
-- Red before A4: RLS is on (A3) with no policy, so every authenticated SELECT reads 0 rows ('… = all@A' etc. are
-- not ok; anon and write cells are ok already: no grant); the guard's "objects exist" line is not ok (views
-- missing); then `relation "public.member_roster" does not exist` (42P01) aborts the file.
begin;
create extension if not exists pgtap with schema extensions;
select plan(478);

\ir test-utils/isolation_prelude_03.psql

-- matrix ---------------------------------------------------------------------------------------------------
create temp table iso_matrix (
  ord int generated always as identity,
  object text not null, op text not null, persona text not null, expected text not null);
create temp table iso_sql (object text not null, op text not null, sql text not null, primary key (object, op));
-- objects this file must cover (guard); kind 'table' = SELECT + 4 writes × 11 personas, 'view' = SELECT × 11
create temp table iso_required (object text primary key, kind text not null check (kind in ('table', 'view')));
-- views over the five tables that another file covers (none in 03); the dependency check honours it
create temp table iso_covered_elsewhere (object text primary key, test_file text not null);
grant select on pg_temp.iso_matrix, pg_temp.iso_sql, pg_temp.iso_required, pg_temp.iso_covered_elsewhere to public;

insert into pg_temp.iso_required (object, kind) values
  ('center_memberships',        'table'),
  ('subscriptions',             'table'),
  ('credit_ledger',             'table'),
  ('credit_ledger_notes',       'table'),
  ('membership_status_changes', 'table'),
  ('member_roster',             'view'),
  ('my_memberships',            'view'),
  ('ledger_history',            'view'),
  ('member_reset_permission',   'view');
-- 05 contract change #12 (A6): my_visits reads credit_ledger from 05 on (its `refunded` column), so guard (d) sees it;
-- its cells (member reads, refunded value, writes) are in 0030's matrix and 0038, under 0030's own coverage guard.
insert into pg_temp.iso_covered_elsewhere (object, test_file) values
  ('my_visits', '0030_isolation_05.test.sql');
-- 07 §9 #9 (ruled by the owner 12 Dec 11:32): console_audit_events (07-M3) reads credit_ledger and center_memberships
-- through its left joins, so guard (d) sees it; its matrix and its own coverage guard are in 0041.
insert into pg_temp.iso_covered_elsewhere (object, test_file) values
  ('console_audit_events', '0041_isolation_07.test.sql');

create temp table iso_personas (ord int primary key, persona text not null unique);
insert into pg_temp.iso_personas values
  (1, 'anon'), (2, 'M'), (3, 'MAB'), (4, 'M2'), (5, 'S'), (6, 'SM'), (7, 'CA'), (8, 'CB'), (9, 'PA'), (10, 'T'), (11, 'MC');

-- expected rows per persona (spec matrix): own@A / own@A,B / own / 0 / all@A / all@B / all, '42501' for anon
create temp table iso_expect (object text, persona text, expected text, primary key (object, persona));
insert into pg_temp.iso_expect (object, persona, expected) values
  -- center_memberships SELECT: 42501 | own@A | own@A,B | own | 0 | own@A | all@A | all@B | all | 0 | 0
  ('center_memberships', 'anon', '42501'),
  ('center_memberships', 'M',    'm:M@A'),
  ('center_memberships', 'MAB',  'm:MAB@A,m:MAB@B'),
  ('center_memberships', 'M2',   'm:M2@A'),
  ('center_memberships', 'S',    ''),
  ('center_memberships', 'SM',   'm:SM@A'),
  ('center_memberships', 'CA',   'm:M2@A,m:M@A,m:MAB@A,m:SM@A,m:T@A'),
  ('center_memberships', 'CB',   'm:MAB@B'),
  ('center_memberships', 'PA',   'm:M2@A,m:MC@C,m:M@A,m:MAB@A,m:MAB@B,m:SM@A,m:T@A'),
  ('center_memberships', 'T',    ''),
  ('center_memberships', 'MC',   ''),
  -- credit_ledger SELECT (ledger_history: same rows, one per entry)
  ('credit_ledger', 'anon', '42501'),
  ('credit_ledger', 'M',    'e:M@A:g,e:M@A:ob'),
  ('credit_ledger', 'MAB',  'e:MAB@A:ob,e:MAB@A:obv,e:MAB@B:g,e:MAB@B:g2,e:MAB@B:g2v'),
  ('credit_ledger', 'M2',   'e:M2@A:ob'),
  ('credit_ledger', 'S',    ''),
  ('credit_ledger', 'SM',   'e:SM@A:g'),
  ('credit_ledger', 'CA',   'e:M2@A:ob,e:M@A:g,e:M@A:ob,e:MAB@A:ob,e:MAB@A:obv,e:SM@A:g,e:T@A:ob'),
  ('credit_ledger', 'CB',   'e:MAB@B:g,e:MAB@B:g2,e:MAB@B:g2v'),
  ('credit_ledger', 'PA',   'e:M2@A:ob,e:MC@C:g,e:MC@C:ob,e:M@A:g,e:M@A:ob,e:MAB@A:ob,e:MAB@A:obv,e:MAB@B:g,e:MAB@B:g2,e:MAB@B:g2v,e:SM@A:g,e:T@A:ob'),
  ('credit_ledger', 'T',    ''),
  ('credit_ledger', 'MC',   ''),
  -- my_memberships SELECT (filters user_id = auth.uid()): own for members, 0 for S, CA, CB, PA, T, MC
  ('my_memberships', 'anon', '42501'),
  ('my_memberships', 'M',    'm:M@A'),
  ('my_memberships', 'MAB',  'm:MAB@A,m:MAB@B'),
  ('my_memberships', 'M2',   'm:M2@A'),
  ('my_memberships', 'S',    ''),
  ('my_memberships', 'SM',   'm:SM@A'),
  ('my_memberships', 'CA',   ''),
  ('my_memberships', 'CB',   ''),
  ('my_memberships', 'PA',   ''),
  ('my_memberships', 'T',    ''),
  ('my_memberships', 'MC',   ''),
  -- subscriptions SELECT: admin-only
  ('subscriptions', 'anon', '42501'),
  ('subscriptions', 'M',    ''),
  ('subscriptions', 'MAB',  ''),
  ('subscriptions', 'M2',   ''),
  ('subscriptions', 'S',    ''),
  ('subscriptions', 'SM',   ''),
  ('subscriptions', 'CA',   's:M@A,s:SM@A'),
  ('subscriptions', 'CB',   's:MAB@B,s:MAB@B:2'),
  ('subscriptions', 'PA',   's:MAB@B,s:MAB@B:2,s:MC@C,s:M@A,s:SM@A'),
  ('subscriptions', 'T',    ''),
  ('subscriptions', 'MC',   ''),
  -- credit_ledger_notes SELECT: admin-only (keyed by entry_id, so labels are the entries')
  ('credit_ledger_notes', 'anon', '42501'),
  ('credit_ledger_notes', 'M',    ''),
  ('credit_ledger_notes', 'MAB',  ''),
  ('credit_ledger_notes', 'M2',   ''),
  ('credit_ledger_notes', 'S',    ''),
  ('credit_ledger_notes', 'SM',   ''),
  ('credit_ledger_notes', 'CA',   'e:M2@A:ob,e:M@A:g,e:M@A:ob,e:MAB@A:ob,e:MAB@A:obv,e:SM@A:g,e:T@A:ob'),
  ('credit_ledger_notes', 'CB',   'e:MAB@B:g,e:MAB@B:g2,e:MAB@B:g2v'),
  ('credit_ledger_notes', 'PA',   'e:M2@A:ob,e:MC@C:g,e:MC@C:ob,e:M@A:g,e:M@A:ob,e:MAB@A:ob,e:MAB@A:obv,e:MAB@B:g,e:MAB@B:g2,e:MAB@B:g2v,e:SM@A:g,e:T@A:ob'),
  ('credit_ledger_notes', 'T',    ''),
  ('credit_ledger_notes', 'MC',   ''),
  -- membership_status_changes SELECT: admin-only
  ('membership_status_changes', 'anon', '42501'),
  ('membership_status_changes', 'M',    ''),
  ('membership_status_changes', 'MAB',  ''),
  ('membership_status_changes', 'M2',   ''),
  ('membership_status_changes', 'S',    ''),
  ('membership_status_changes', 'SM',   ''),
  ('membership_status_changes', 'CA',   'sc:M2@A'),
  ('membership_status_changes', 'CB',   'sc:MAB@B:1,sc:MAB@B:2'),
  ('membership_status_changes', 'PA',   'sc:M2@A,sc:MAB@B:1,sc:MAB@B:2,sc:MC@C'),
  ('membership_status_changes', 'T',    ''),
  ('membership_status_changes', 'MC',   ''),
  -- centers SELECT (02 + member branch): 42501 | A | A,B | A | A | A | A | B | A,B,C | 0 | 0
  ('centers', 'anon', '42501'),
  ('centers', 'M',    'A'),
  ('centers', 'MAB',  'A,B'),
  ('centers', 'M2',   'A'),
  ('centers', 'S',    'A'),
  ('centers', 'SM',   'A'),
  ('centers', 'CA',   'A'),
  ('centers', 'CB',   'B'),
  ('centers', 'PA',   'A,B,C'),
  ('centers', 'T',    ''),
  ('centers', 'MC',   ''),
  -- profiles of M: own for M, 0 for everyone else (O-1: CA and PA read no member profile; '—' cells read 0)
  ('profiles of M', 'anon', '42501'),
  ('profiles of M', 'M',    'M'),
  ('profiles of M', 'MAB',  ''),
  ('profiles of M', 'M2',   ''),
  ('profiles of M', 'S',    ''),
  ('profiles of M', 'SM',   ''),
  ('profiles of M', 'CA',   ''),
  ('profiles of M', 'CB',   ''),
  ('profiles of M', 'PA',   ''),
  ('profiles of M', 'T',    ''),
  ('profiles of M', 'MC',   ''),
  -- auth_pins (user_id, must_change_pin) of M: CA and PA 1 row (roster pending flag), everyone else 0
  ('auth_pins of M', 'anon', '42501'),
  ('auth_pins of M', 'M',    ''),
  ('auth_pins of M', 'MAB',  ''),
  ('auth_pins of M', 'M2',   ''),
  ('auth_pins of M', 'S',    ''),
  ('auth_pins of M', 'SM',   ''),
  ('auth_pins of M', 'CA',   'M'),
  ('auth_pins of M', 'CB',   ''),
  ('auth_pins of M', 'PA',   'M'),
  ('auth_pins of M', 'T',    ''),
  ('auth_pins of M', 'MC',   '');

-- SELECT cells. ledger_history = credit_ledger's rows; member_roster and member_reset_permission =
-- center_memberships' rows (base RLS through security_invoker views).
insert into pg_temp.iso_matrix (object, op, persona, expected)
select o.object, 'SELECT', p.persona, e.expected
  from (values (1, 'center_memberships', 'center_memberships'), (2, 'subscriptions', 'subscriptions'),
               (3, 'credit_ledger', 'credit_ledger'), (4, 'credit_ledger_notes', 'credit_ledger_notes'),
               (5, 'membership_status_changes', 'membership_status_changes'), (6, 'centers', 'centers'),
               (7, 'profiles of M', 'profiles of M'), (8, 'auth_pins of M', 'auth_pins of M'),
               (9, 'member_roster', 'center_memberships'), (10, 'my_memberships', 'my_memberships'),
               (11, 'ledger_history', 'credit_ledger'), (12, 'member_reset_permission', 'center_memberships'))
       as o(oi, object, expect_from)
 cross join pg_temp.iso_personas p
  join pg_temp.iso_expect e on e.object = o.expect_from and e.persona = p.persona
 order by o.oi, p.ord;

-- "INSERT/UPDATE/DELETE/TRUNCATE any 03 table": 42501 for every persona (writes only in definer functions)
insert into pg_temp.iso_matrix (object, op, persona, expected)
select t, o, p.persona, '42501'
  from unnest(array['center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes',
                    'membership_status_changes']) with ordinality as t(t, ti)
 cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as o(o, oi)
 cross join pg_temp.iso_personas p
 order by ti, oi, p.ord;

-- "EXECUTE private.reset_pin_decision": no for every client persona (admin_* cases: A5/A6, T-2)
insert into pg_temp.iso_matrix (object, op, persona, expected)
select 'private.reset_pin_decision', 'EXECUTE', p.persona, '42501' from pg_temp.iso_personas p order by p.ord;

insert into pg_temp.iso_sql (object, op, sql) values
  ('center_memberships', 'SELECT',   $q$ select id from public.center_memberships $q$),
  ('center_memberships', 'INSERT',   $q$ insert into public.center_memberships (user_id, center_id, phone_e164, display_name, consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by) values (pg_temp.fx('S'), pg_temp.fx('B'), '+919000003004', 'E2E Iso3 X', now(), pg_temp.fx('CB'), 'center_admin', 'r1-draft', pg_temp.fx('CB')) $q$),
  ('center_memberships', 'UPDATE',   $q$ update public.center_memberships set display_name = 'E2E Iso3 Y' where id = pg_temp.fx('m:MAB@B') $q$),
  ('center_memberships', 'DELETE',   $q$ delete from public.center_memberships where id = pg_temp.fx('m:MAB@B') $q$),
  ('center_memberships', 'TRUNCATE', $q$ truncate public.center_memberships cascade $q$),

  ('subscriptions', 'SELECT',   $q$ select id from public.subscriptions $q$),
  ('subscriptions', 'INSERT',   $q$ insert into public.subscriptions (membership_id, user_id, center_id, order_ref, credits, created_by) values (pg_temp.fx('m:M@A'), pg_temp.fx('M'), pg_temp.fx('A'), 'E2E-ISO3-X', 1, pg_temp.fx('CA')) $q$),
  ('subscriptions', 'UPDATE',   $q$ update public.subscriptions set voided_at = now(), voided_by = pg_temp.fx('CB') where id = pg_temp.fx('s:MAB@B') $q$),
  ('subscriptions', 'DELETE',   $q$ delete from public.subscriptions where id = pg_temp.fx('s:MAB@B') $q$),
  ('subscriptions', 'TRUNCATE', $q$ truncate public.subscriptions cascade $q$),

  ('credit_ledger', 'SELECT',   $q$ select id from public.credit_ledger $q$),
  ('credit_ledger', 'INSERT',   $q$ insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, voids_entry_id) values (pg_temp.fx('m:M@A'), pg_temp.fx('M'), pg_temp.fx('A'), 'opening_balance_void', -10, pg_temp.fx('e:M@A:ob')) $q$),
  ('credit_ledger', 'UPDATE',   $q$ update public.credit_ledger set quantity = 100 where id = pg_temp.fx('e:MAB@B:g') $q$),
  ('credit_ledger', 'DELETE',   $q$ delete from public.credit_ledger where id = pg_temp.fx('e:MAB@B:g2v') $q$),
  ('credit_ledger', 'TRUNCATE', $q$ truncate public.credit_ledger cascade $q$),

  ('credit_ledger_notes', 'SELECT',   $q$ select entry_id from public.credit_ledger_notes $q$),
  ('credit_ledger_notes', 'INSERT',   $q$ insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role) values (pg_temp.fx('e:M@A:g'), pg_temp.fx('M'), pg_temp.fx('A'), 'E2E iso3 x', pg_temp.fx('CA'), 'center_admin') $q$),
  ('credit_ledger_notes', 'UPDATE',   $q$ update public.credit_ledger_notes set reason = 'E2E iso3 y' where entry_id = pg_temp.fx('e:MAB@B:g') $q$),
  ('credit_ledger_notes', 'DELETE',   $q$ delete from public.credit_ledger_notes where entry_id = pg_temp.fx('e:MAB@B:g') $q$),
  ('credit_ledger_notes', 'TRUNCATE', $q$ truncate public.credit_ledger_notes $q$),

  ('membership_status_changes', 'SELECT',   $q$ select id from public.membership_status_changes $q$),
  ('membership_status_changes', 'INSERT',   $q$ insert into public.membership_status_changes (membership_id, user_id, center_id, status, reason, actor_id, actor_role) values (pg_temp.fx('m:M@A'), pg_temp.fx('M'), pg_temp.fx('A'), 'paused', 'E2E iso3 x', pg_temp.fx('CA'), 'center_admin') $q$),
  ('membership_status_changes', 'UPDATE',   $q$ update public.membership_status_changes set reason = 'E2E iso3 y' where id = pg_temp.fx('sc:MAB@B:1') $q$),
  ('membership_status_changes', 'DELETE',   $q$ delete from public.membership_status_changes where id = pg_temp.fx('sc:MAB@B:1') $q$),
  ('membership_status_changes', 'TRUNCATE', $q$ truncate public.membership_status_changes $q$),

  ('centers',        'SELECT', $q$ select id from public.centers $q$),
  ('profiles of M',  'SELECT', $q$ select id from public.profiles where id = pg_temp.fx('M') $q$),
  ('auth_pins of M', 'SELECT', $q$ select user_id from public.auth_pins where user_id = pg_temp.fx('M') and (must_change_pin or not must_change_pin) $q$),

  ('member_roster',           'SELECT', $q$ select id from public.member_roster $q$),
  ('my_memberships',          'SELECT', $q$ select membership_id from public.my_memberships $q$),
  ('ledger_history',          'SELECT', $q$ select id from public.ledger_history $q$),
  ('member_reset_permission', 'SELECT', $q$ select membership_id from public.member_reset_permission $q$),

  ('private.reset_pin_decision', 'EXECUTE', $q$ select private.reset_pin_decision(pg_temp.fx('CA'), pg_temp.fx('M'), pg_temp.fx('A')) $q$);

-- value checks compare sets of 'label|…' strings, independent of collation and row order
create function pg_temp.sorted(p text[]) returns text[] language sql immutable as $$
  select coalesce(array_agg(x order by x collate "C"), '{}') from unnest(p) as u(x)
$$;

-- own coverage guard (4) -----------------------------------------------------------------------------------
-- (a) the required list is exactly the 5 ledger-family tables 0008 defers here + the 4 03 views
select is(
  array(select r.object || ':' || r.kind from pg_temp.iso_required r order by (r.object || ':' || r.kind) collate "C"),
  array['center_memberships:table', 'credit_ledger:table', 'credit_ledger_notes:table', 'ledger_history:view',
        'member_reset_permission:view', 'member_roster:view', 'membership_status_changes:table',
        'my_memberships:view', 'subscriptions:table'],
  'guard: required = 5 ledger-family tables (deferred by 0008 #2) + member_roster, my_memberships, ledger_history, member_reset_permission');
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
-- (c) every cell present: 11 personas × SELECT (+ INSERT/UPDATE/DELETE/TRUNCATE for tables), each with its SQL
select is(
  array(select r.object || ' ' || o.op || ' ' || p.persona
          from pg_temp.iso_required r
          cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) as o(op)
          cross join pg_temp.iso_personas p
         where (r.kind = 'table' or o.op = 'SELECT')
           and not exists (select 1 from pg_temp.iso_matrix m
                            join pg_temp.iso_sql s on s.object = m.object and s.op = m.op
                           where m.object = r.object and m.op = o.op and m.persona = p.persona)
         order by (r.object || ' ' || o.op || ' ' || p.persona) collate "C"),
  '{}'::text[],
  'guard: 11 personas × every 03 table (SELECT, INSERT, UPDATE, DELETE, TRUNCATE) and view (SELECT) are in the matrix; missing cells listed');
-- (d) any view in public that reads one of the five tables is required here or covered elsewhere
select is(
  array(select distinct v.relname::text collate "C"
          from pg_rewrite rw
          join pg_class v on v.oid = rw.ev_class
          join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = rw.oid and d.refclassid = 'pg_class'::regclass
          join pg_class t on t.oid = d.refobjid
         where v.relnamespace = 'public'::regnamespace and v.relkind in ('v', 'm') and v.oid <> t.oid
           and t.relnamespace = 'public'::regnamespace
           and t.relname in ('center_memberships', 'subscriptions', 'credit_ledger', 'credit_ledger_notes', 'membership_status_changes')
           and v.relname not in (select object from pg_temp.iso_required)
           and v.relname not in (select object from pg_temp.iso_covered_elsewhere)
         order by 1),
  '{}'::text[],
  'guard: every public view over a ledger-family table is in this matrix (or listed as covered elsewhere)');

-- matrix (352): one statement per object, so a red object still prints its lines ---------------------------
select * from pg_temp.run_matrix('center_memberships');         -- 11 + 44
select * from pg_temp.run_matrix('subscriptions');              -- 11 + 44
select * from pg_temp.run_matrix('credit_ledger');              -- 11 + 44
select * from pg_temp.run_matrix('credit_ledger_notes');        -- 11 + 44
select * from pg_temp.run_matrix('membership_status_changes');  -- 11 + 44
select * from pg_temp.run_matrix('centers');                    -- 11
select * from pg_temp.run_matrix('profiles of M');              -- 11
select * from pg_temp.run_matrix('auth_pins of M');             -- 11
-- views last: they do not exist before A4, so the file aborts here while red (42P01 on member_roster)
select * from pg_temp.run_matrix('member_roster');              -- 11
select * from pg_temp.run_matrix('my_memberships');             -- 11
select * from pg_temp.run_matrix('ledger_history');             -- 11
select * from pg_temp.run_matrix('member_reset_permission');    -- 11
reset role;

-- EXECUTE private.reset_pin_decision: denied to every client persona (11) -----------------------------------
-- (anon has no USAGE on schema private; authenticated must not hold EXECUTE: service_role only)
select * from pg_temp.run_matrix('private.reset_pin_decision');
reset role;

-- view shape (10): roster columns (AC-24), my_memberships, ledger_history has no reason/actor (AC-21, D-36) -----
select columns_are('public', 'member_roster',
  array['id', 'center_id', 'user_id', 'display_name', 'phone_e164', 'status', 'status_changed_at', 'created_at',
        'consent_confirmed_at', 'consent_confirmed_by', 'consent_actor_role', 'consent_notice_version',
        'balance', 'has_live_opening_balance'],
  'member_roster columns = spec M1 (membership columns + balance + has_live_opening_balance)');
select col_type_is('public', 'member_roster', 'balance', 'integer', 'member_roster.balance is integer');
select col_type_is('public', 'member_roster', 'has_live_opening_balance', 'boolean', 'member_roster.has_live_opening_balance is boolean');
select columns_are('public', 'my_memberships',
  array['membership_id', 'center_id', 'center_name', 'center_slug', 'center_location', 'status', 'balance'],
  'my_memberships columns = membership_id, center_id, center_name, center_slug, center_location, status, balance');
select col_type_is('public', 'my_memberships', 'balance', 'integer', 'my_memberships.balance is integer');
select columns_are('public', 'ledger_history',
  array['id', 'membership_id', 'user_id', 'center_id', 'entry_type', 'quantity', 'order_ref', 'voids_entry_id',
        'voided_by_entry_id', 'voided_at', 'created_at', 'visit_id', 'visit_token_no', 'visit_status',
        'visit_credit_returned'],
  'ledger_history columns = spec M1 (no reason, no actor) + visit token (04) + visit_status, visit_credit_returned (07-A AC-9a)');
select hasnt_column('public', 'ledger_history', 'reason', 'ledger_history has no reason column (D-36)');
select hasnt_column('public', 'ledger_history', 'actor_id', 'ledger_history has no actor_id column (D-36)');
select hasnt_column('public', 'ledger_history', 'actor_role', 'ledger_history has no actor_role column (D-36)');
select columns_are('public', 'member_reset_permission', array['membership_id', 'can_reset_pin'],
  'member_reset_permission columns = membership_id, can_reset_pin');

-- AC-24 roster values, read as CA (5) ----------------------------------------------------------------------
select pg_temp."as"('CA');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(r.id) || '=' || r.balance from public.member_roster r order by 1)),
  pg_temp.sorted(array['m:M2@A=3', 'm:M@A=15', 'm:MAB@A=0', 'm:SM@A=2', 'm:T@A=1']),
  'AC-24: CA roster balance = SUM per membership (OB + grant, voided OB = 0, paused keeps 3)');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(r.id) || '=' || r.has_live_opening_balance from public.member_roster r order by 1)),
  pg_temp.sorted(array['m:M2@A=true', 'm:M@A=true', 'm:MAB@A=false', 'm:SM@A=false', 'm:T@A=true']),
  'AC-24: has_live_opening_balance (voided OB → false, grant only → false)');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(r.id) || '=' || p.must_change_pin
          from public.member_roster r join public.auth_pins p on p.user_id = r.user_id order by 1)),
  pg_temp.sorted(array['m:M2@A=false', 'm:M@A=false', 'm:MAB@A=false', 'm:SM@A=false', 'm:T@A=true']),
  'AC-24: pending-PIN flag readable for every roster row at A (auth_pins_select_members), T pending');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(r.id) || '=' || r.status || '|' || r.display_name || '|' || r.phone_e164 || '|' || r.consent_notice_version
          from public.member_roster r where r.id = pg_temp.fx('m:M2@A'))),
  pg_temp.sorted(array['m:M2@A=paused|E2E Iso3 Member Two|+919000003003|r1-draft']),
  'AC-24: roster row carries the membership''s own name, phone copy, status and consent version');
select pg_temp."as"('CB');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(r.id) || '=' || r.balance || '|' || r.display_name from public.member_roster r order by 1)),
  pg_temp.sorted(array['m:MAB@B=5|E2E Iso3 AB at B']),
  'AC-24/O-1: CB roster = MAB@B only, balance 5 (grant + voided grant), B''s own display name');
reset role;

-- AC-21 member values (4) ----------------------------------------------------------------------------------
select pg_temp."as"('M');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(m.membership_id) || '|' || pg_temp.lbl(m.center_id) || '|' || m.center_name || '|'
               || m.center_slug || '|' || m.center_location || '|' || m.status || '|' || m.balance
          from public.my_memberships m order by 1)),
  pg_temp.sorted(array['m:M@A|A|E2E Iso3 A|e2e-iso3-a|E2E Iso3 Street A|active|15']),
  'AC-21: M my_memberships = A only, center name/slug/location, active, balance 15');
select pg_temp."as"('MAB');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(m.membership_id) || '|' || m.status || '|' || m.balance from public.my_memberships m order by 1)),
  pg_temp.sorted(array['m:MAB@A|active|0', 'm:MAB@B|active|5']),
  'AC-21: MAB my_memberships = A (0) and B (5), separate wallets');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(h.id) || '|' || h.entry_type || '|' || h.quantity || '|'
               || case when h.voided_by_entry_id is null then '-' else pg_temp.lbl(h.voided_by_entry_id) end || '|' || (h.voided_at is not null)
          from public.ledger_history h order by 1)),
  pg_temp.sorted(array['e:MAB@A:ob|opening_balance|4|e:MAB@A:obv|true', 'e:MAB@A:obv|opening_balance_void|-4|-|false',
        'e:MAB@B:g2v|grant_void|-3|-|false', 'e:MAB@B:g2|grant|3|e:MAB@B:g2v|true', 'e:MAB@B:g|grant|5|-|false']),
  'AC-21: MAB ledger_history marks each voided entry with its void (voided_by_entry_id, voided_at)');
select pg_temp."as"('M2');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(m.membership_id) || '|' || m.status || '|' || m.balance from public.my_memberships m)),
  pg_temp.sorted(array['m:M2@A|paused|3']),
  'AC-21: M2 sees own status paused and balance 3 (reason stays admin-only)');
reset role;

-- AC-19 read side: a center admin at an inactive center reads nothing (7) ----------------------------------
select pg_temp."as"('CC');
select pg_temp.check_rows($q$ select id from public.center_memberships $q$, '{}', 'AC-19: CC (center_admin@C, C inactive) center_memberships = {}');
select pg_temp.check_rows($q$ select id from public.credit_ledger $q$, '{}', 'AC-19: CC credit_ledger = {}');
select pg_temp.check_rows($q$ select id from public.subscriptions $q$, '{}', 'AC-19: CC subscriptions = {}');
select pg_temp.check_rows($q$ select entry_id from public.credit_ledger_notes $q$, '{}', 'AC-19: CC credit_ledger_notes = {}');
select pg_temp.check_rows($q$ select id from public.membership_status_changes $q$, '{}', 'AC-19: CC membership_status_changes = {}');
select pg_temp.check_rows($q$ select id from public.member_roster $q$, '{}', 'AC-19: CC member_roster = {}');
select pg_temp.check_rows($q$ select user_id from public.auth_pins where user_id = pg_temp.fx('MC') $q$, '{}', 'AC-19: CC auth_pins of MC = {}');
reset role;

-- D-34 own rows: M's token whose session is gone reads nothing from any 03 relation or centers (1) -----------
do $$ begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.fx('M'), 'role', 'authenticated', 'session_id', '00000000-0000-4000-8000-00000000d3ff')::text, true);
end $$;
set local role authenticated;
select is(
  array(select x from (
    select 'center_memberships' as x where exists (select 1 from public.center_memberships)
    union all select 'credit_ledger' where exists (select 1 from public.credit_ledger)
    union all select 'my_memberships' where exists (select 1 from public.my_memberships)
    union all select 'ledger_history' where exists (select 1 from public.ledger_history)
    union all select 'member_roster' where exists (select 1 from public.member_roster)
    union all select 'centers' where exists (select 1 from public.centers)) q order by q.x collate "C"),
  '{}'::text[],
  'D-34: M with a session_id that has no auth.sessions row reads nothing (own-row branch requires a live session)');
reset role;

-- D-40: MC's membership at inactive C is hidden, visible after in-test reactivation, hidden again (7) ---------
select pg_temp."as"('MC');
select pg_temp.check_rows($q$ select membership_id from public.my_memberships $q$, '{}', 'D-40: MC my_memberships = {} while C is inactive');
reset role;
update public.centers set is_active = true where id = pg_temp.fx('C');
select pg_temp."as"('MC');
select pg_temp.check_rows($q$ select id from public.center_memberships $q$, '{m:MC@C}', 'D-40: after reactivation MC center_memberships = {m:MC@C}');
select is(
  pg_temp.sorted(array(select pg_temp.lbl(m.membership_id) || '|' || m.status || '|' || m.balance from public.my_memberships m)),
  pg_temp.sorted(array['m:MC@C|active|11']),
  'D-40: after reactivation MC my_memberships shows C with every credit kept (11)');
select pg_temp.check_rows($q$ select id from public.ledger_history $q$, '{e:MC@C:g,e:MC@C:ob}', 'D-40: after reactivation MC ledger_history = both C entries');
select pg_temp.check_rows($q$ select id from public.member_roster $q$, '{m:MC@C}', 'D-40: after reactivation MC member_roster = own row');
select pg_temp.check_rows($q$ select id from public.centers $q$, '{C}', 'D-40: after reactivation MC centers = {C}');
reset role;
update public.centers set is_active = false where id = pg_temp.fx('C');
select pg_temp."as"('MC');
select pg_temp.check_rows($q$ select membership_id from public.my_memberships $q$, '{}', 'D-40: deactivated again → MC my_memberships = {}');
reset role;

-- A5 (T-2): EXECUTE of the 4 member functions: no for every client persona (44) -----------------------------
-- (spec §Isolation matrix "EXECUTE new public.admin_*": service_role only; anon and authenticated → 42501).
-- Red before A5: the first call aborts the file with 42883 `function public.admin_check_member(uuid, uuid) does
-- not exist` (check_denied re-raises a missing function).
insert into pg_temp.iso_matrix (object, op, persona, expected)
select f, 'EXECUTE', p.persona, '42501'
  from unnest(array['public.admin_check_member', 'public.admin_create_or_attach_member',
                    'public.admin_update_member_name', 'public.admin_set_membership_status']) with ordinality as x(f, fi)
 cross join pg_temp.iso_personas p
 order by fi, p.ord;
insert into pg_temp.iso_sql (object, op, sql) values
  ('public.admin_check_member', 'EXECUTE',
   $q$ select public.admin_check_member(pg_temp.fx('CA'), pg_temp.fx('A')) $q$),
  ('public.admin_create_or_attach_member', 'EXECUTE',
   $q$ select public.admin_create_or_attach_member(pg_temp.fx('CA'), gen_random_uuid(), repeat('a', 64), pg_temp.fx('A'),
         '+919000003099', 'E2E Iso3 Exec', true, 'r1-draft', gen_random_uuid(), null::text) $q$),
  ('public.admin_update_member_name', 'EXECUTE',
   $q$ select public.admin_update_member_name(pg_temp.fx('CA'), gen_random_uuid(), repeat('a', 64), pg_temp.fx('m:M@A'),
         'E2E Iso3 Exec') $q$),
  ('public.admin_set_membership_status', 'EXECUTE',
   $q$ select public.admin_set_membership_status(pg_temp.fx('CA'), gen_random_uuid(), repeat('a', 64), pg_temp.fx('m:M@A'),
         'paused'::public.membership_status, 'E2E Iso3 Exec') $q$);
select * from pg_temp.run_matrix('public.admin_check_member');              -- 11
select * from pg_temp.run_matrix('public.admin_create_or_attach_member');   -- 11
select * from pg_temp.run_matrix('public.admin_update_member_name');        -- 11
select * from pg_temp.run_matrix('public.admin_set_membership_status');     -- 11
reset role;

-- A6 (T-2): EXECUTE of the 3 ledger functions: no for every client persona (33) -----------------------------
-- (spec §Isolation matrix "EXECUTE new public.admin_*": service_role only; anon and authenticated → 42501).
-- Red before A6: the first call aborts the file with 42883 `function public.admin_record_grant(uuid, uuid, text,
-- uuid, integer, text) does not exist` (check_denied re-raises a missing function).
insert into pg_temp.iso_matrix (object, op, persona, expected)
select f, 'EXECUTE', p.persona, '42501'
  from unnest(array['public.admin_record_grant', 'public.admin_record_opening_balance',
                    'public.admin_void_entry']) with ordinality as x(f, fi)
 cross join pg_temp.iso_personas p
 order by fi, p.ord;
insert into pg_temp.iso_sql (object, op, sql) values
  ('public.admin_record_grant', 'EXECUTE',
   $q$ select public.admin_record_grant(pg_temp.fx('CA'), gen_random_uuid(), repeat('a', 64), pg_temp.fx('m:M@A'),
         5, 'WP-ISO3-EXEC-1'::text) $q$),
  ('public.admin_record_opening_balance', 'EXECUTE',
   $q$ select public.admin_record_opening_balance(pg_temp.fx('CA'), gen_random_uuid(), repeat('a', 64), pg_temp.fx('m:M2@A'),
         5, 'E2E Iso3 Exec'::text) $q$),
  ('public.admin_void_entry', 'EXECUTE',
   $q$ select public.admin_void_entry(pg_temp.fx('CA'), gen_random_uuid(), repeat('a', 64), pg_temp.fx('e:M@A:g'),
         'E2E Iso3 Exec'::text) $q$);
select * from pg_temp.run_matrix('public.admin_record_grant');              -- 11
select * from pg_temp.run_matrix('public.admin_record_opening_balance');    -- 11
select * from pg_temp.run_matrix('public.admin_void_entry');                -- 11
reset role;

select * from finish();
rollback;
