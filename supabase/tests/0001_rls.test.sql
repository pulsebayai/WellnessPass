-- AC-8: profiles readable only by owner; anon reads nothing; auth_pins service-role only.
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

-- fixtures (test numbers only)
insert into auth.users (id, instance_id, aud, role, email, phone)
values
  ('00000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1@users.wellnesspass.invalid', '919000000001'),
  ('00000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-2@users.wellnesspass.invalid', '919000000002');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000000001', 'E2E Member', '+919000000001'),
  ('00000000-0000-4000-8000-000000000002', 'E2E Staff', '+919000000002');
insert into public.auth_pins (user_id, pin_hash) values
  ('00000000-0000-4000-8000-000000000001', 'x');

select has_table('public', 'profiles', 'profiles exists');
select has_table('public', 'auth_pins', 'auth_pins exists');
select ok((select relrowsecurity from pg_class where oid = 'public.profiles'::regclass), 'RLS on profiles');
select ok((select relrowsecurity from pg_class where oid = 'public.auth_pins'::regclass), 'RLS on auth_pins');
select has_table('public', 'auth_rate_limits', 'auth_rate_limits exists');
select ok((select relrowsecurity from pg_class where oid = 'public.auth_rate_limits'::regclass), 'RLS on auth_rate_limits');

select throws_ok(
  $$ insert into public.profiles (id, display_name, phone_e164) values ('00000000-0000-4000-8000-000000000002', 'x', '+915000000000') $$,
  '23514', null, 'phone check constraint rejects non-mobile number');

-- authenticated as user 1 (a live session, as every GoTrue access token has: 02 A-46 / D-34, test change #10)
insert into auth.sessions (id, user_id) values ('00000000-0000-4000-8000-00000000d001', '00000000-0000-4000-8000-000000000001');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"00000000-0000-4000-8000-00000000d001"}', true);
select results_eq($$ select display_name from public.profiles $$, $$ values ('E2E Member'::text) $$, 'user sees only own profile');
select throws_ok($$ select * from public.auth_pins $$, '42501', null, 'authenticated cannot read auth_pins');
select throws_ok($$ select * from public.auth_rate_limits $$, '42501', null, 'authenticated cannot read auth_rate_limits');
select throws_ok($$ update public.profiles set display_name = 'x' $$, '42501', null, 'authenticated cannot update profiles');
select throws_ok($$ insert into public.profiles (id, display_name, phone_e164) values (gen_random_uuid(), 'x', '+919000000009') $$, '42501', null, 'authenticated cannot insert profiles');
select throws_ok($$ delete from public.profiles $$, '42501', null, 'authenticated cannot delete profiles');

-- anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$ select * from public.profiles $$, '42501', null, 'anon cannot read profiles at all (no grant, stricter than RLS-only)');
select throws_ok($$ select * from public.auth_pins $$, '42501', null, 'anon cannot read auth_pins');

reset role;
select ok(not has_function_privilege('anon', 'public.hit_rate_limit(text, int)', 'EXECUTE'), 'anon cannot call hit_rate_limit');
select ok(not has_function_privilege('authenticated', 'public.hit_rate_limit(text, int)', 'EXECUTE'), 'authenticated cannot call hit_rate_limit');
select ok(not has_table_privilege('anon', 'public.profiles', 'SELECT'), 'anon has no SELECT grant on profiles');
select ok(not has_function_privilege('authenticated', 'public.pin_attempt(uuid, boolean)', 'EXECUTE'), 'authenticated cannot call pin_attempt');
select * from finish();
rollback;
