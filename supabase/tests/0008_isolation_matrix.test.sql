-- 02 step 6 (M1 part 2): isolation matrix (AC-21), profiles visibility (AC-22), immediate effect of a revoke
-- (AC-11 DB side), pending-PIN gate (AC-16 DB side), RLS helper semantics (spec Data model → RLS helpers).
-- One row per cell of spec §Isolation matrix (write/"any op" cells expanded per table and op).
-- Fixtures and helpers: test-utils/isolation_prelude.psql (A-3). Test data only: +91 90000 008xx.
--
-- Template for 03–08: a new center-scoped table either gets rows here (SELECT for all 7 personas +
-- INSERT/UPDATE/DELETE/TRUNCATE) or is listed in iso_covered_elsewhere with the file that covers it.
-- The coverage guard fails otherwise.
begin;
create extension if not exists pgtap with schema extensions;
select plan(278);

\ir test-utils/isolation_prelude.psql

-- matrix ---------------------------------------------------------------------------------------------------
create temp table iso_matrix (
  ord int generated always as identity,
  object text not null, op text not null, persona text not null, expected text not null);
create temp table iso_sql (object text not null, op text not null, sql text not null, primary key (object, op));
create temp table iso_covered_elsewhere (object text primary key, test_file text not null);
grant select on pg_temp.iso_matrix, pg_temp.iso_sql to public;

-- SELECT cells (expected: '42501' or the labels of the fixture rows the persona reads; '' = 0 rows)
insert into pg_temp.iso_matrix (object, op, persona, expected) values
  ('centers', 'SELECT', 'anon', '42501'),
  ('centers', 'SELECT', 'M',    ''),
  ('centers', 'SELECT', 'S',    'A'),
  ('centers', 'SELECT', 'CA',   'A'),
  ('centers', 'SELECT', 'PA',   'A,B,C'),
  ('centers', 'SELECT', 'T',    ''),
  ('centers', 'SELECT', 'CA*',  ''),

  ('role_assignments', 'SELECT', 'anon', '42501'),
  ('role_assignments', 'SELECT', 'M',    ''),
  ('role_assignments', 'SELECT', 'S',    'ra:S@A'),
  ('role_assignments', 'SELECT', 'CA',   'ra:CA@A,ra:R@A,ra:S@A,ra:T@A'),
  ('role_assignments', 'SELECT', 'PA',   'ra:CA*@C,ra:CA@A,ra:PA,ra:R@A,ra:S@A,ra:SB@B,ra:T@A'),
  ('role_assignments', 'SELECT', 'T',    ''),
  ('role_assignments', 'SELECT', 'CA*',  'ra:CA*@C'),

  ('profiles', 'SELECT', 'anon', '42501'),
  ('profiles', 'SELECT', 'M',    'M'),
  ('profiles', 'SELECT', 'S',    'S'),
  ('profiles', 'SELECT', 'CA',   'CA,S,T'),
  ('profiles', 'SELECT', 'PA',   'CA,CA*,PA,S,SB,T'),
  ('profiles', 'SELECT', 'T',    ''),
  ('profiles', 'SELECT', 'CA*',  'CA*'),

  ('auth_pins', 'SELECT (user_id, must_change_pin)', 'anon', '42501'),
  ('auth_pins', 'SELECT (user_id, must_change_pin)', 'M',    ''),
  ('auth_pins', 'SELECT (user_id, must_change_pin)', 'S',    ''),
  ('auth_pins', 'SELECT (user_id, must_change_pin)', 'CA',   'CA,S,T'),
  ('auth_pins', 'SELECT (user_id, must_change_pin)', 'PA',   'CA,CA*,PA,S,SB,T'),
  ('auth_pins', 'SELECT (user_id, must_change_pin)', 'T',    ''),
  ('auth_pins', 'SELECT (user_id, must_change_pin)', 'CA*',  '');

-- "auth_pins other columns SELECT": 42501 for every persona, per column
insert into pg_temp.iso_matrix (object, op, persona, expected)
select 'auth_pins', 'SELECT ' || c, p, '42501'
  from unnest(array['pin_hash', 'failed_attempts', 'locked_until', 'updated_at']) with ordinality as c(c, ci)
 cross join unnest(array['anon', 'M', 'S', 'CA', 'PA', 'T', 'CA*']) with ordinality as p(p, pi)
 order by ci, pi;

-- "audit_events, idempotency_keys any op": 42501 for every persona, except audit_events SELECT (below)
insert into pg_temp.iso_matrix (object, op, persona, expected)
select t, o, p, '42501'
  from unnest(array['audit_events', 'idempotency_keys']) with ordinality as t(t, ti)
 cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as o(o, oi)
 cross join unnest(array['anon', 'M', 'S', 'CA', 'PA', 'T', 'CA*']) with ordinality as p(p, pi)
 where not (t = 'audit_events' and o = 'SELECT')
 order by ti, oi, pi;

-- audit_events SELECT (07 spec Test strategy §9 #1, ruled by the owner 12 Dec 11:32; 07-M3, D-64): the granted columns
-- under RLS: anon 42501; M, S, T, CA* 0 rows; CA the rows at A; PA every fixture row incl. the null-center one. Was
-- 42501 for every persona. The fixture audit rows are inserted below; each is labelled by its object_id. Still 35
-- audit_events cells.
insert into pg_temp.iso_matrix (object, op, persona, expected) values
  ('audit_events', 'SELECT', 'anon', '42501'),
  ('audit_events', 'SELECT', 'M',    ''),
  ('audit_events', 'SELECT', 'S',    ''),
  ('audit_events', 'SELECT', 'CA',   'A'),
  ('audit_events', 'SELECT', 'PA',   'A,B,C,ra:PA'),
  ('audit_events', 'SELECT', 'T',    ''),
  ('audit_events', 'SELECT', 'CA*',  '');
insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason) values
  ('00000000-0000-4000-8000-000000000804', 'platform_admin', 'center.created', 'center',
   '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-0000000c0801', 'E2E iso audit'),
  ('00000000-0000-4000-8000-000000000804', 'platform_admin', 'center.created', 'center',
   '00000000-0000-4000-8000-0000000c0802', '00000000-0000-4000-8000-0000000c0802', 'E2E iso audit'),
  ('00000000-0000-4000-8000-000000000804', 'platform_admin', 'center.deactivated', 'center',
   '00000000-0000-4000-8000-0000000c0803', '00000000-0000-4000-8000-0000000c0803', 'E2E iso audit'),
  ('00000000-0000-4000-8000-000000000804', 'platform_admin', 'role.assigned', 'role_assignment',
   '00000000-0000-4000-8000-00000000a803', null, 'E2E iso audit');

-- "INSERT/UPDATE/DELETE/TRUNCATE on any 02 table or auth_pins": 42501 for every persona
-- (includes the cross-center writes: S/CA at A writing B rows, CA granting itself a role at B, …)
insert into pg_temp.iso_matrix (object, op, persona, expected)
select t, o, p, '42501'
  from unnest(array['centers', 'role_assignments', 'profiles', 'auth_pins']) with ordinality as t(t, ti)
 cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality as o(o, oi)
 cross join unnest(array['anon', 'M', 'S', 'CA', 'PA', 'T', 'CA*']) with ordinality as p(p, pi)
 order by ti, oi, pi;

-- view last: it does not exist before step 6, so the file aborts here while red
insert into pg_temp.iso_matrix (object, op, persona, expected) values
  ('my_role_assignments', 'SELECT', 'anon', '42501'),
  ('my_role_assignments', 'SELECT', 'M',    ''),
  ('my_role_assignments', 'SELECT', 'S',    'ra:S@A'),
  ('my_role_assignments', 'SELECT', 'CA',   'ra:CA@A'),
  ('my_role_assignments', 'SELECT', 'PA',   'ra:PA'),
  ('my_role_assignments', 'SELECT', 'T',    ''),
  ('my_role_assignments', 'SELECT', 'CA*',  '');

insert into pg_temp.iso_sql (object, op, sql) values
  ('centers', 'SELECT',   $q$ select id from public.centers $q$),
  ('centers', 'INSERT',   $q$ insert into public.centers (slug, name) values ('e2e-iso-x', 'E2E Iso X') $q$),
  ('centers', 'UPDATE',   $q$ update public.centers set name = 'E2E Iso Y' where id = pg_temp.fx('B') $q$),
  ('centers', 'DELETE',   $q$ delete from public.centers where id = pg_temp.fx('B') $q$),
  ('centers', 'TRUNCATE', $q$ truncate public.centers $q$),

  ('role_assignments', 'SELECT',   $q$ select id from public.role_assignments $q$),
  ('role_assignments', 'INSERT',   $q$ insert into public.role_assignments (user_id, role, center_id) values (pg_temp.fx('M'), 'center_admin', pg_temp.fx('B')) $q$),
  ('role_assignments', 'UPDATE',   $q$ update public.role_assignments set revoked_at = now() where center_id = pg_temp.fx('B') $q$),
  ('role_assignments', 'DELETE',   $q$ delete from public.role_assignments where center_id = pg_temp.fx('B') $q$),
  ('role_assignments', 'TRUNCATE', $q$ truncate public.role_assignments $q$),

  ('profiles', 'SELECT',   $q$ select id from public.profiles $q$),
  ('profiles', 'INSERT',   $q$ insert into public.profiles (id, display_name, phone_e164) values (gen_random_uuid(), 'E2E Iso X', '+919000000899') $q$),
  ('profiles', 'UPDATE',   $q$ update public.profiles set display_name = 'E2E Iso Y' where id = pg_temp.fx('SB') $q$),
  ('profiles', 'DELETE',   $q$ delete from public.profiles where id = pg_temp.fx('SB') $q$),
  ('profiles', 'TRUNCATE', $q$ truncate public.profiles $q$),

  ('auth_pins', 'SELECT (user_id, must_change_pin)', $q$ select user_id from public.auth_pins where must_change_pin or not must_change_pin $q$),
  ('auth_pins', 'SELECT pin_hash',        $q$ select pin_hash from public.auth_pins $q$),
  ('auth_pins', 'SELECT failed_attempts', $q$ select failed_attempts from public.auth_pins $q$),
  ('auth_pins', 'SELECT locked_until',    $q$ select locked_until from public.auth_pins $q$),
  ('auth_pins', 'SELECT updated_at',      $q$ select updated_at from public.auth_pins $q$),
  ('auth_pins', 'INSERT',   $q$ insert into public.auth_pins (user_id, pin_hash) values (pg_temp.fx('M'), 'x') $q$),
  ('auth_pins', 'UPDATE',   $q$ update public.auth_pins set must_change_pin = false where user_id = pg_temp.fx('T') $q$),
  ('auth_pins', 'DELETE',   $q$ delete from public.auth_pins where user_id = pg_temp.fx('SB') $q$),
  ('auth_pins', 'TRUNCATE', $q$ truncate public.auth_pins $q$),

  ('audit_events', 'SELECT',   $q$ select object_id from public.audit_events $q$),  -- 07 §9 #1: rows mapped by object_id
  ('audit_events', 'INSERT',   $q$ insert into public.audit_events (actor_role, action, object_type, object_id, center_id) values ('system', 'center.created', 'center', pg_temp.fx('B'), pg_temp.fx('B')) $q$),
  ('audit_events', 'UPDATE',   $q$ update public.audit_events set reason = 'E2E iso' $q$),
  ('audit_events', 'DELETE',   $q$ delete from public.audit_events $q$),
  ('audit_events', 'TRUNCATE', $q$ truncate public.audit_events $q$),

  ('idempotency_keys', 'SELECT',   $q$ select key from public.idempotency_keys $q$),
  ('idempotency_keys', 'INSERT',   $q$ insert into public.idempotency_keys (actor_id, key, action, request_hash) values (pg_temp.fx('M'), gen_random_uuid(), 'center.create', repeat('a', 64)) $q$),
  ('idempotency_keys', 'UPDATE',   $q$ update public.idempotency_keys set response = '{}' $q$),
  ('idempotency_keys', 'DELETE',   $q$ delete from public.idempotency_keys $q$),
  ('idempotency_keys', 'TRUNCATE', $q$ truncate public.idempotency_keys $q$),

  ('my_role_assignments', 'SELECT', $q$ select id from public.my_role_assignments $q$);

-- 03 tables (approved test change #2, 03 step A3, T-1): covered by 0020's matrix and its own coverage guard
-- 04 tables (approved test change #24, 04 step A3): covered by 0023's matrix and its own coverage guard
-- 05 views (approved contract change #1, 05 step A6; tester A-4): covered by 0030's matrix and its own coverage guard.
-- Inert in this file's guard (it scans tables, relkind r/p, with center_id); listed so the deferral is explicit.
-- 05 platform_settings (approved contract change #1, 05 step A7; tester A-4): a table without center_id, covered by
-- 0030's matrix (part 2) and its own coverage guard; inert here for the same reason.
insert into pg_temp.iso_covered_elsewhere (object, test_file) values
  ('center_memberships',        '0020_isolation_03.test.sql'),
  ('subscriptions',             '0020_isolation_03.test.sql'),
  ('credit_ledger',             '0020_isolation_03.test.sql'),
  ('credit_ledger_notes',       '0020_isolation_03.test.sql'),
  ('membership_status_changes', '0020_isolation_03.test.sql'),
  ('menu_items',                '0023_isolation_04.test.sql'),
  ('visits',                    '0023_isolation_04.test.sql'),
  ('orders',                    '0023_isolation_04.test.sql'),
  ('staff_queue',               '0030_isolation_05.test.sql'),
  ('staff_unserved_visits',     '0030_isolation_05.test.sql'),
  ('platform_settings',         '0030_isolation_05.test.sql');

-- coverage guard (2) ---------------------------------------------------------------------------------------
-- A public table with center_id passes when RLS is on and it is either fully in iso_matrix (SELECT for all
-- 7 personas, INSERT/UPDATE/DELETE/TRUNCATE for all 7) or listed in iso_covered_elsewhere (03: 0020, 04: 0023).
select is(
  array(
    select c.relname::text
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'center_id' and not a.attisdropped)
       and (not c.relrowsecurity
            or (c.relname not in (select object from pg_temp.iso_covered_elsewhere)
                and (select count(distinct (m.op, m.persona)) from pg_temp.iso_matrix m
                      where m.object = c.relname and m.op in ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')) < 35))
     order by 1),
  '{}'::text[],
  'coverage guard: every public table with center_id has RLS and is in the matrix list');
select ok(
  array(select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind in ('r', 'p')
           and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'center_id' and not a.attisdropped))
    @> array['audit_events', 'role_assignments'],
  'coverage guard is not vacuous: it sees role_assignments and audit_events');

-- matrix (245): one statement per object, so a red object still prints its lines -------------------------
select * from pg_temp.run_matrix('centers');              -- 7 + 28
select * from pg_temp.run_matrix('role_assignments');     -- 7 + 28
select * from pg_temp.run_matrix('profiles');             -- 7 + 28
select * from pg_temp.run_matrix('auth_pins');            -- 7 + 28 + 28
select * from pg_temp.run_matrix('audit_events');         -- 35
select * from pg_temp.run_matrix('idempotency_keys');     -- 35
select * from pg_temp.run_matrix('my_role_assignments');  -- 7
reset role;

-- RLS helpers called directly (20; spec Data model → RLS helpers) ----------------------------------------
select pg_temp."as"('S');
select pg_temp.check_rows($q$ select private.my_center_ids() $q$, '{A}', 'helpers: S my_center_ids() = {A} (default roles include staff)');
select pg_temp.check_rows($q$ select private.my_center_ids('{center_admin}') $q$, '{}', 'helpers: S my_center_ids(''{center_admin}'') = {}');
select is(private.is_platform_admin(), false, 'helpers: S is_platform_admin() = false');
select is(private.has_center_role(pg_temp.fx('A')), true, 'helpers: S has_center_role(A) = true');
select is(private.has_center_role(pg_temp.fx('B')), false, 'helpers: S has_center_role(B) = false');
select is(private.pin_change_pending(), false, 'helpers: S pin_change_pending() = false');
select pg_temp."as"('CA');
select pg_temp.check_rows($q$ select private.my_center_ids('{center_admin}') $q$, '{A}', 'helpers: CA my_center_ids(''{center_admin}'') = {A}');
select is(private.has_center_role(pg_temp.fx('A'), '{center_admin}'), true, 'helpers: CA has_center_role(A, {center_admin}) = true');
select pg_temp.check_rows($q$ select private.visible_profile_ids() $q$, '{CA,S,T}', 'helpers: CA visible_profile_ids() = {CA,S,T} (active roles at A; not R, SB, M)');
select pg_temp."as"('PA');
select is(private.is_platform_admin(), true, 'helpers: PA is_platform_admin() = true');
select pg_temp.check_rows($q$ select private.my_center_ids() $q$, '{}', 'helpers: PA my_center_ids() = {} (no center role)');
select pg_temp.check_rows($q$ select private.visible_profile_ids() $q$, '{CA,CA*,PA,S,SB,T}', 'helpers: PA visible_profile_ids() = every user with an active role');
select pg_temp."as"('T');
select is(private.pin_change_pending(), true, 'helpers: T pin_change_pending() = true');
select pg_temp.check_rows($q$ select private.my_center_ids() $q$, '{}', 'helpers: T my_center_ids() = {} while the PIN change is pending');
select is(private.has_center_role(pg_temp.fx('A')), false, 'helpers: T has_center_role(A) = false while pending');
select pg_temp."as"('CA*');
select pg_temp.check_rows($q$ select private.my_center_ids('{center_admin}') $q$, '{}', 'helpers: CA* my_center_ids(''{center_admin}'') = {} (C inactive)');
select is(private.has_center_role(pg_temp.fx('C'), '{center_admin}'), false, 'helpers: CA* has_center_role(C, {center_admin}) = false (C inactive)');
select pg_temp."as"('M');
select pg_temp.check_rows($q$ select private.my_center_ids() $q$, '{}', 'helpers: M my_center_ids() = {}');
select is(private.is_platform_admin(), false, 'helpers: M is_platform_admin() = false');
select pg_temp.check_rows($q$ select private.visible_profile_ids() $q$, '{}', 'helpers: M visible_profile_ids() = {}');
reset role;

-- AC-22 (1) -------------------------------------------------------------------------------------------------
select pg_temp."as"('CA');
select pg_temp.check_rows(
  $q$ select id from public.profiles where display_name is not null and phone_e164 is not null $q$, '{CA,S,T}',
  'AC-22: CA reads own + active-role users at A, not members without a role, not staff only at B, not removed staff');
reset role;

-- AC-16 (5): same claims before and after the flag is set --------------------------------------------------
create function pg_temp.readable_relations() returns text[] language sql stable as $$
  select coalesce(array_agg(c.relname::text order by c.relname), '{}')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
     and (has_table_privilege(c.oid, 'SELECT') or has_any_column_privilege(c.oid, 'SELECT'))
$$;
create function pg_temp.nonempty_reads() returns text[] language plpgsql as $$
declare r text; n bigint; v_out text[] := '{}';
begin
  foreach r in array pg_temp.readable_relations() loop
    execute format('select count(*) from public.%I', r) into n;
    if n > 0 then v_out := v_out || format('%s: %s rows', r, n); end if;
  end loop;
  return v_out;
end $$;

update public.auth_pins set must_change_pin = false where user_id = pg_temp.fx('T');
select pg_temp."as"('T');
select pg_temp.check_rows($q$ select id from public.centers $q$, '{A}', 'AC-16 sanity: T with the flag off reads centers {A}');
select pg_temp.check_rows($q$ select id from public.profiles $q$, '{T}', 'AC-16 sanity: T with the flag off reads own profile');
select pg_temp.check_rows($q$ select id from public.my_role_assignments $q$, '{ra:T@A}', 'AC-16 sanity: T with the flag off reads my_role_assignments {staff@A}');
select ok(pg_temp.readable_relations() @> array['auth_pins', 'centers', 'my_role_assignments', 'profiles', 'role_assignments'],
  'AC-16 sanity: authenticated can read centers, role_assignments, profiles, auth_pins, my_role_assignments');
reset role;
update public.auth_pins set must_change_pin = true where user_id = pg_temp.fx('T');
set local role authenticated;  -- T's claims unchanged: issued before the flag
select is(pg_temp.nonempty_reads(), '{}'::text[],
  'AC-16: T with claims issued before the flag reads 0 rows from every table and view');
reset role;

-- AC-11 (5): revoke commits inside the transaction; S keeps the same claims --------------------------------
select pg_temp."as"('S');
select pg_temp.check_rows($q$ select id from public.centers $q$, '{A}', 'AC-11 sanity: S reads centers {A} before the revoke');
reset role;
update public.role_assignments set revoked_at = now(), revoked_by = pg_temp.fx('CA') where id = pg_temp.fx('ra:S@A');
set local role authenticated;  -- S's claims unchanged
select pg_temp.check_rows($q$ select id from public.centers $q$, '{}', 'AC-11: revoke S at A, S''s next statement reads 0 rows of A (centers)');
select pg_temp.check_rows($q$ select id from public.my_role_assignments $q$, '{}', 'AC-11: after the revoke S reads 0 my_role_assignments rows');
select pg_temp."as"('CA');
select pg_temp.check_rows($q$ select id from public.profiles $q$, '{CA,T}', 'AC-11/AC-22: after the revoke CA no longer reads S''s profile');
select pg_temp.check_rows($q$ select user_id from public.auth_pins where must_change_pin or not must_change_pin $q$, '{CA,T}',
  'AC-11/AC-35: after the revoke CA no longer reads S''s pin flag');
reset role;

select * from finish();
rollback;
