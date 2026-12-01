-- 02 step 4 (M1 part 1): centers table, trigger, checks, grants. AC-3, AC-32 (`demo` reserved), A-1, D-14.
-- Runs as the migration owner (postgres) unless a case switches role. Test data only (docs/test-data.md).
begin;
create extension if not exists pgtap with schema extensions;
select plan(41);

-- fixtures: one active center owned by the test transaction
insert into public.centers (id, slug, name) values
  ('00000000-0000-4000-8000-0000000c0a01', 'e2e-tmp-0005-a', 'E2E Tmp 0005 A');

-- RLS + grants (A-1: RLS on; D-14: client roles hold SELECT only)
select ok((select relrowsecurity from pg_class where oid = 'public.centers'::regclass), 'RLS enabled on centers');
select ok((select relrowsecurity from pg_class where oid = 'public.role_assignments'::regclass), 'RLS enabled on role_assignments');
select table_privs_are('public', 'centers', 'authenticated', array['SELECT'], 'authenticated holds SELECT only on centers');
select table_privs_are('public', 'role_assignments', 'authenticated', array['SELECT'], 'authenticated holds SELECT only on role_assignments');

-- AC-3: no role can DELETE or TRUNCATE centers (no grant → 42501; RLS alone would silently delete 0 rows)
set local role anon;
select throws_ok($$ delete from public.centers $$, '42501', null, 'DELETE on centers denied for anon');
select throws_ok($$ truncate public.centers $$, '42501', null, 'TRUNCATE on centers denied for anon');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$ delete from public.centers $$, '42501', null, 'DELETE on centers denied for authenticated');
select throws_ok($$ truncate public.centers $$, '42501', null, 'TRUNCATE on centers denied for authenticated');
reset role;
set local role service_role;
select throws_ok($$ delete from public.centers $$, '42501', null, 'DELETE on centers denied for service_role');
select throws_ok($$ truncate public.centers $$, '42501', null, 'TRUNCATE on centers denied for service_role');
reset role;
select is((select count(*)::int from public.centers where id = '00000000-0000-4000-8000-0000000c0a01'), 1, 'center still present after denied DELETE/TRUNCATE');

-- AC-3: id, slug, created_at immutable even for the owner (trigger)
select throws_ok($$ update public.centers set id = gen_random_uuid() where slug = 'e2e-tmp-0005-a' $$,
  '42501', 'centers: id, slug and created_at are immutable', 'owner UPDATE of id raises 42501');
select throws_ok($$ update public.centers set slug = 'e2e-tmp-0005-z' where slug = 'e2e-tmp-0005-a' $$,
  '42501', 'centers: id, slug and created_at are immutable', 'owner UPDATE of slug raises 42501');
select throws_ok($$ update public.centers set created_at = created_at - interval '1 day' where slug = 'e2e-tmp-0005-a' $$,
  '42501', 'centers: id, slug and created_at are immutable', 'owner UPDATE of created_at raises 42501');
select lives_ok($$ update public.centers set name = 'E2E Tmp 0005 A2', location = 'Test street' where slug = 'e2e-tmp-0005-a' $$,
  'owner UPDATE of name/location is allowed');

-- slug check (format, length, reserved incl. demo) → 23514
select throws_ok(format($$ insert into public.centers (slug, name) values (%L, %L) $$, s, 'E2E Tmp slug ' || n),
  '23514', null, format('slug check rejects %s', d))
from (values
  (1, 'ab', 'ab (2 chars)'),
  (2, repeat('a', 41), '41 chars'),
  (3, 'Upper', 'Upper'),
  (4, 'a--b', 'a--b'),
  (5, '-a', '-a'),
  (6, 'a-', 'a-'),
  (7, 'demo', 'reserved demo'),
  (8, 'admin', 'reserved admin'),
  (9, 'api', 'reserved api'),
  (10, 'console', 'reserved console'),
  (11, 'login', 'reserved login'),
  (12, 'tv', 'reserved tv'),
  (13, 'new', 'reserved new')
) as t(n, s, d);
select lives_ok($$ insert into public.centers (slug, name) values ('abc', 'E2E Tmp slug 3') $$, 'slug of 3 chars accepted');
select lives_ok(format($$ insert into public.centers (slug, name) values (%L, 'E2E Tmp slug 40') $$, repeat('b', 40)), 'slug of 40 chars accepted');

-- name unique, case- and trim-insensitive
select lives_ok($$ insert into public.centers (slug, name) values ('e2e-tmp-0005-n1', 'E2E Tmp 1') $$, 'name "E2E Tmp 1" inserts');
select throws_ok($$ insert into public.centers (slug, name) values ('e2e-tmp-0005-n2', ' e2e tmp 1 ') $$,
  '23505', null, 'name unique case/trim-insensitive: " e2e tmp 1 " → 23505');

-- timezone validated by the trigger on INSERT and UPDATE
select throws_ok($$ insert into public.centers (slug, name, timezone) values ('e2e-tmp-0005-tz', 'E2E Tmp tz', 'Mars/Olympus') $$,
  '22023', 'invalid_timezone', 'unknown timezone on INSERT → 22023 invalid_timezone');
select throws_ok($$ update public.centers set timezone = 'Mars/Olympus' where slug = 'e2e-tmp-0005-a' $$,
  '22023', 'invalid_timezone', 'unknown timezone on UPDATE → 22023 invalid_timezone');
select is((select timezone from public.centers where slug = 'e2e-tmp-0005-a'), 'Asia/Kolkata', 'timezone defaults to Asia/Kolkata');

-- is_active ↔ deactivated_at maintained by the trigger
select ok((select is_active and deactivated_at is null from public.centers where slug = 'e2e-tmp-0005-a'), 'new center is active with deactivated_at null');
update public.centers set is_active = false where slug = 'e2e-tmp-0005-a';
select ok((select not is_active and deactivated_at is not null from public.centers where slug = 'e2e-tmp-0005-a'), 'is_active=false sets deactivated_at');
update public.centers set is_active = true where slug = 'e2e-tmp-0005-a';
select ok((select is_active and deactivated_at is null from public.centers where slug = 'e2e-tmp-0005-a'), 'is_active=true clears deactivated_at');
select lives_ok($$ insert into public.centers (slug, name, is_active) values ('e2e-tmp-0005-off', 'E2E Tmp off', false) $$, 'insert inactive center');
select ok((select deactivated_at is not null from public.centers where slug = 'e2e-tmp-0005-off'), 'INSERT with is_active=false sets deactivated_at');

select ok(exists(select 1 from pg_constraint where conrelid = 'public.centers'::regclass and conname = 'centers_active_consistent' and contype = 'c'),
  'centers_active_consistent exists');

select * from finish();
rollback;
