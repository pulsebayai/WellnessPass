-- 02 step 4 (M1 part 1): role_assignments constraints, indexes and update trigger (AC-9 DB side, FR-2),
-- plus the two M1 column changes built in this step (auth_pins.must_change_pin, profiles_display_name_len).
-- Runs as the migration owner (postgres). Test data only: +91 90000 006xx numbers (docs/test-data.md).
begin;
create extension if not exists pgtap with schema extensions;
select plan(33);

select has_type('public', 'staff_role', 'type public.staff_role exists');
select enum_has_labels('public', 'staff_role', array['staff', 'center_admin', 'platform_admin'], 'staff_role labels');

-- fixtures. U1, U2, P have profiles; X is an actor with an auth user only (no profile).
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000000601', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-601@users.wellnesspass.invalid', '919000000601'),
  ('00000000-0000-4000-8000-000000000602', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-602@users.wellnesspass.invalid', '919000000602'),
  ('00000000-0000-4000-8000-000000000603', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-603@users.wellnesspass.invalid', '919000000603'),
  ('00000000-0000-4000-8000-000000000604', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-604@users.wellnesspass.invalid', '919000000604');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000000601', 'E2E Tmp 601', '+919000000601'),
  ('00000000-0000-4000-8000-000000000602', 'E2E Tmp 602', '+919000000602'),
  ('00000000-0000-4000-8000-000000000603', 'E2E Tmp 603', '+919000000603');
insert into public.centers (id, slug, name) values
  ('00000000-0000-4000-8000-0000000c0601', 'e2e-tmp-0006-a', 'E2E Tmp 0006 A'),
  ('00000000-0000-4000-8000-0000000c0602', 'e2e-tmp-0006-b', 'E2E Tmp 0006 B');
insert into public.role_assignments (id, user_id, role, center_id, created_by) values
  ('00000000-0000-4000-8000-00000000a004', '00000000-0000-4000-8000-000000000603', 'staff', '00000000-0000-4000-8000-0000000c0602', null);

-- AC-9: one active role per person per center
select lives_ok($$ insert into public.role_assignments (id, user_id, role, center_id, created_by) values
  ('00000000-0000-4000-8000-00000000a001', '00000000-0000-4000-8000-000000000601', 'staff', '00000000-0000-4000-8000-0000000c0601', '00000000-0000-4000-8000-000000000604') $$,
  'first active staff role at A inserts');
select throws_ok($$ insert into public.role_assignments (user_id, role, center_id) values
  ('00000000-0000-4000-8000-000000000601', 'center_admin', '00000000-0000-4000-8000-0000000c0601') $$,
  '23505', null, 'second active role for the same user + center → 23505');

-- one active platform_admin per user
select lives_ok($$ insert into public.role_assignments (id, user_id, role, center_id) values
  ('00000000-0000-4000-8000-00000000a002', '00000000-0000-4000-8000-000000000602', 'platform_admin', null) $$,
  'first active platform_admin inserts');
select throws_ok($$ insert into public.role_assignments (user_id, role, center_id) values
  ('00000000-0000-4000-8000-000000000602', 'platform_admin', null) $$,
  '23505', null, 'second active platform_admin → 23505');

-- revocation is the one allowed change
select lives_ok($$ update public.role_assignments set revoked_at = now(), revoked_by = '00000000-0000-4000-8000-000000000604'
  where id = '00000000-0000-4000-8000-00000000a001' $$, 'revocation (revoked_at, revoked_by) succeeds');
select ok((select revoked_at is not null and revoked_by = '00000000-0000-4000-8000-000000000604'
  from public.role_assignments where id = '00000000-0000-4000-8000-00000000a001'), 'revoked row keeps its history (revoked_at, revoked_by set)');

select lives_ok($$ insert into public.role_assignments (id, user_id, role, center_id, created_by) values
  ('00000000-0000-4000-8000-00000000a003', '00000000-0000-4000-8000-000000000601', 'staff', '00000000-0000-4000-8000-0000000c0601', '00000000-0000-4000-8000-000000000604') $$,
  'revoked row + new active row at the same center → ok');

-- scope and time checks
select throws_ok($$ insert into public.role_assignments (user_id, role, center_id) values
  ('00000000-0000-4000-8000-000000000603', 'platform_admin', '00000000-0000-4000-8000-0000000c0601') $$,
  '23514', null, 'platform_admin with a center → 23514');
select throws_ok($$ insert into public.role_assignments (user_id, role, center_id) values
  ('00000000-0000-4000-8000-000000000603', 'staff', null) $$,
  '23514', null, 'staff without a center → 23514');
select throws_ok($$ insert into public.role_assignments (user_id, role, center_id, created_at, revoked_at) values
  ('00000000-0000-4000-8000-000000000603', 'staff', '00000000-0000-4000-8000-0000000c0601', now(), now() - interval '1 day') $$,
  '23514', null, 'revoked_at before created_at → 23514');

-- revoked rows are immutable (even for the owner)
select throws_ok($$ update public.role_assignments set revoked_at = null, revoked_by = null where id = '00000000-0000-4000-8000-00000000a001' $$,
  '42501', 'role_assignments: revoked rows are immutable', 'un-revoking a revoked row → 42501');
select throws_ok($$ update public.role_assignments set revoked_by = '00000000-0000-4000-8000-000000000602' where id = '00000000-0000-4000-8000-00000000a001' $$,
  '42501', 'role_assignments: revoked rows are immutable', 'changing revoked_by on a revoked row → 42501');
select throws_ok($$ update public.role_assignments set role = 'center_admin' where id = '00000000-0000-4000-8000-00000000a001' $$,
  '42501', 'role_assignments: revoked rows are immutable', 'changing role on a revoked row → 42501');

-- active rows: only revocation may change
select throws_ok($$ update public.role_assignments set role = 'center_admin' where id = '00000000-0000-4000-8000-00000000a003' $$,
  '42501', 'role_assignments: only revocation may change', 'changing role on an active row → 42501');
select throws_ok($$ update public.role_assignments set center_id = '00000000-0000-4000-8000-0000000c0602' where id = '00000000-0000-4000-8000-00000000a003' $$,
  '42501', 'role_assignments: only revocation may change', 'changing center_id on an active row → 42501');
select throws_ok($$ update public.role_assignments set user_id = '00000000-0000-4000-8000-000000000603' where id = '00000000-0000-4000-8000-00000000a003' $$,
  '42501', 'role_assignments: only revocation may change', 'changing user_id on an active row → 42501');
select throws_ok($$ update public.role_assignments set created_by = '00000000-0000-4000-8000-000000000602' where id = '00000000-0000-4000-8000-00000000a003' $$,
  '42501', 'role_assignments: only revocation may change', 'changing created_by (value → other value) on an active row → 42501');

-- FK set-null exception: deleting the actor's auth user nulls created_by / revoked_by, active and revoked rows alike
select lives_ok($$ delete from auth.users where id = '00000000-0000-4000-8000-000000000604' $$, 'deleting the actor auth user succeeds');
select ok((select created_by is null and revoked_by is null and revoked_at is not null
  from public.role_assignments where id = '00000000-0000-4000-8000-00000000a001'), 'revoked row: created_by and revoked_by nulled, still revoked');
select ok((select created_by is null and revoked_at is null
  from public.role_assignments where id = '00000000-0000-4000-8000-00000000a003'), 'active row: created_by nulled, still active');

-- deleting a profile cascades its assignments
select lives_ok($$ delete from public.profiles where id = '00000000-0000-4000-8000-000000000603' $$, 'deleting a profile succeeds');
select is((select count(*)::int from public.role_assignments where user_id = '00000000-0000-4000-8000-000000000603'), 0,
  'deleting the profile cascades its assignments');

-- M1 column changes built in step 4
select col_not_null('public', 'auth_pins', 'must_change_pin', 'auth_pins.must_change_pin is not null');
select col_default_is('public', 'auth_pins', 'must_change_pin', 'false'::text, 'auth_pins.must_change_pin defaults to false');
select throws_ok($$ update public.profiles set display_name = '   ' where id = '00000000-0000-4000-8000-000000000601' $$,
  '23514', null, 'profiles_display_name_len rejects a blank name');
select throws_ok(format($$ update public.profiles set display_name = %L where id = '00000000-0000-4000-8000-000000000601' $$, repeat('n', 81)),
  '23514', null, 'profiles_display_name_len rejects 81 characters');

-- A-33 (step 17r): an active row never carries revoked_by (role_assignments_revoked_pair: revoked_by null or revoked_at set).
-- X2 is a second actor with an auth user only. 602 has no role at B yet; a003 (601 @ A) is still active here.
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000000605', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-605@users.wellnesspass.invalid', '919000000605');
select throws_ok($$ insert into public.role_assignments (user_id, role, center_id, revoked_by) values
  ('00000000-0000-4000-8000-000000000602', 'staff', '00000000-0000-4000-8000-0000000c0602', '00000000-0000-4000-8000-000000000605') $$,
  '23514', 'new row for relation "role_assignments" violates check constraint "role_assignments_revoked_pair"',
  'insert an active row with revoked_by set and revoked_at null → 23514 role_assignments_revoked_pair');
select throws_ok($$ update public.role_assignments set revoked_by = '00000000-0000-4000-8000-000000000605'
  where id = '00000000-0000-4000-8000-00000000a003' $$,
  '23514', 'new row for relation "role_assignments" violates check constraint "role_assignments_revoked_pair"',
  'update an active row set revoked_by = <uid>, revoked_at stays null → 23514 role_assignments_revoked_pair');
select lives_ok($$ update public.role_assignments set revoked_at = now(), revoked_by = '00000000-0000-4000-8000-000000000605'
  where id = '00000000-0000-4000-8000-00000000a003' $$, 'revocation setting both revoked_at and revoked_by → lives (guard)');
select lives_ok($$ delete from auth.users where id = '00000000-0000-4000-8000-000000000605' $$, 'deleting the revoking actor X2 succeeds (guard)');
select ok((select revoked_by is null and revoked_at is not null
  from public.role_assignments where id = '00000000-0000-4000-8000-00000000a003'),
  'deleting the revoking actor still nulls revoked_by on a revoked row (guard)');

select * from finish();
rollback;
