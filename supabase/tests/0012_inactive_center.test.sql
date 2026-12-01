-- 02 step 8: AC-4 inactive center, DB side (spec AC-4 (a), (c) DB side, (d), (e); reactivation; removals made
-- while inactive stay removed). (b) console admission is pw `console-shell` (step 12); (c) app mode is jx
-- `routing` (step 14).
-- (a) / (e) and the helper / RLS reads are step-6 behaviour (green before step 8; guards). Red driver before the
-- build: `function public.admin_create_or_attach(…) does not exist` (42883 aborts the file at section (d)).
-- Calls run as service_role with service-role claims, as console-admin will. Business errors must RETURN
-- {"ok":false,"code":…}; pg_temp.call turns an unexpected raise into {"raised": sqlstate, …}.
-- Fixtures: test-utils/isolation_prelude.psql (C inactive, CA* = center_admin@C) plus SC (staff@C only) and
-- SC2 (staff@C, removed while C is inactive). Test numbers +91 90000 013xx only.
begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

\ir test-utils/isolation_prelude.psql

-- extra personas ------------------------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000001301', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1301@users.wellnesspass.invalid', '919000001301'),
  ('00000000-0000-4000-8000-000000001302', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1302@users.wellnesspass.invalid', '919000001302'),
  -- stand-ins for the GoTrue users console-admin creates before a new-phone call (no profile)
  ('00000000-0000-4000-8000-000000001310', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1310@users.wellnesspass.invalid', '919000001310'),
  ('00000000-0000-4000-8000-000000001311', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1311@users.wellnesspass.invalid', '919000001311'),
  ('00000000-0000-4000-8000-000000001312', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1312@users.wellnesspass.invalid', '919000001312');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000001301', 'E2E Tmp Staff C 1301',  '+919000001301'),
  ('00000000-0000-4000-8000-000000001302', 'E2E Tmp Staff C2 1302', '+919000001302');
insert into public.auth_pins (user_id, pin_hash, must_change_pin) values
  ('00000000-0000-4000-8000-000000001301', 'x', false),
  ('00000000-0000-4000-8000-000000001302', 'x', false);
insert into public.role_assignments (id, user_id, role, center_id, created_by) values
  ('00000000-0000-4000-8000-00000000c301', '00000000-0000-4000-8000-000000001301', 'staff', '00000000-0000-4000-8000-0000000c0803', '00000000-0000-4000-8000-000000000804'),
  ('00000000-0000-4000-8000-00000000c302', '00000000-0000-4000-8000-000000001302', 'staff', '00000000-0000-4000-8000-0000000c0803', '00000000-0000-4000-8000-000000000804');
insert into pg_temp.iso_fx (label, id) values
  ('SC',       '00000000-0000-4000-8000-000000001301'),
  ('SC2',      '00000000-0000-4000-8000-000000001302'),
  ('ra:SC@C',  '00000000-0000-4000-8000-00000000c301'),
  ('ra:SC2@C', '00000000-0000-4000-8000-00000000c302');

-- helpers -------------------------------------------------------------------------------------------------
create function pg_temp.k(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000f' || lpad(p_n::text, 4, '0'))::uuid $$;
create function pg_temp.h(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t12-request-' || p_n, 'UTF8')), 'hex') $$;
-- bcrypt-shaped test value (spec regex ^\$2[aby]\$[0-9]{2}\$.{53}$; not a hash of any PIN)
create function pg_temp.bh() returns text language sql immutable as $$
  select '$2b$08$' || rpad('E2EtestOnlyNotARealBcryptHash', 53, 'x') $$;

create function pg_temp.call(p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    execute p_sql into r;
  exception
    when undefined_function or undefined_table then raise;  -- structural red: abort the file
    when others then r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform set_config('role', 'none', true);
  return r;
end $$;

create function pg_temp.sql_coa(p_actor text, p_key int, p_center text, p_role text, p_phone text, p_name text,
                                p_new uuid) returns text language sql as $$
  select format('select public.admin_create_or_attach(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.staff_role, '
                '%L::text, %L::text, %L::uuid, %L::text)',
                pg_temp.fx(p_actor), pg_temp.k(p_key), pg_temp.h(p_key), pg_temp.fx(p_center), p_role, p_phone, p_name,
                p_new, pg_temp.bh()) $$;
create function pg_temp.sql_check(p_actor text, p_center text, p_role text) returns text language sql as $$
  select format('select to_jsonb(public.admin_check_assign(%L::uuid, %L::uuid, %L::public.staff_role))',
                pg_temp.fx(p_actor), pg_temp.fx(p_center), p_role) $$;

-- fingerprint of everything an account / role function may write, idempotency_keys included
create function pg_temp.state() returns text language sql as $$
  select concat_ws(' | ',
    'profiles ' || (select count(*) || ' ' || md5(coalesce(string_agg(p::text, ',' order by p.id), '')) from public.profiles p),
    'pins ' || (select count(*) || ' ' || md5(coalesce(string_agg(a::text, ',' order by a.user_id), '')) from public.auth_pins a),
    'assignments ' || (select count(*) || ' ' || md5(coalesce(string_agg(r::text, ',' order by r.id), ''))
                         from public.role_assignments r),
    'audit ' || (select count(*) from public.audit_events),
    'idem ' || (select count(*) from public.idempotency_keys)) $$;

-- 2 TAP lines: exact error body, then nothing written (decided before the claim, so no idempotency row either)
create function pg_temp.expect(p_desc text, p_sql text, p_code text) returns setof text language plpgsql as $$
declare s0 text; r jsonb;
begin
  s0 := pg_temp.state();
  r := pg_temp.call(p_sql);
  return next is(r, jsonb_build_object('ok', false, 'code', p_code), p_desc || ' → ' || p_code);
  return next is(pg_temp.state(), s0, p_desc || ': writes nothing (no profiles, pins, assignments, audit or idempotency rows)');
end $$;

create temp table t12_r (label text primary key, r jsonb);
create temp table t12_c as
  select count(*) as total, count(*) filter (where revoked_at is null) as active
    from public.role_assignments where center_id = '00000000-0000-4000-8000-0000000c0803';

-- (a) assignments at inactive C are kept but grant nothing (4) ---------------------------------------------
select is((select active::int from pg_temp.t12_c), 3,
  'AC-4(a): assignments at inactive C are kept (CA*, SC, SC2 active rows)');
select is((select count(*)::int from private.user_center_ids(pg_temp.fx('CA*'), '{staff,center_admin}')), 0,
  'AC-4(a): user_center_ids returns nothing for the admin of inactive C');
select is((select count(*)::int from private.user_center_ids(pg_temp.fx('SC'), '{staff,center_admin}')), 0,
  'AC-4(a): user_center_ids returns nothing for staff whose only center is C');
select is(private.actor_gate(pg_temp.fx('CA*')), 'forbidden',
  'AC-4(b) DB side: actor_gate of an admin of inactive centers only → forbidden');

-- (a) / (c) reads through RLS while C is inactive (5) ------------------------------------------------------
select pg_temp."as"('SC');
select pg_temp.check_rows('select private.my_center_ids()', '{}',
  'AC-4(a): SC my_center_ids() = {} while C is inactive');
select pg_temp.check_rows('select id from public.my_role_assignments', '{}',
  'AC-4(c) DB side: staff whose only center is C reads 0 my_role_assignments rows');
select pg_temp.check_rows('select id from public.centers', '{}',
  'AC-4(a): SC reads no center while C is inactive');
select pg_temp."as"('CA*');
select pg_temp.check_rows('select id from public.centers', '{}',
  'AC-4(a): CA* reads no center while C is inactive');
select pg_temp.check_rows('select id from public.profiles', '{CA*}',
  'AC-4(a): CA* reads only their own profile (not the staff of C)');
reset role;

-- (e) the platform admin still sees C, marked inactive (2) -------------------------------------------------
select pg_temp."as"('PA');
select pg_temp.check_rows(format('select id from public.centers where id = %L', pg_temp.fx('C')), '{C}',
  'AC-4(e): the platform admin reads inactive C');
select is((select is_active from public.centers where id = pg_temp.fx('C')), false,
  'AC-4(e): C is marked inactive (is_active=false) for the platform admin');
reset role;

-- (d) creating accounts or assigning roles at inactive C (8) ----------------------------------------------
select * from pg_temp.expect('AC-4(d): platform admin creates staff at C (new phone)',
  pg_temp.sql_coa('PA', 1, 'C', 'staff', '+919000001310', 'E2E Tmp 1310', '00000000-0000-4000-8000-000000001310'),
  'center_inactive');
select * from pg_temp.expect('AC-4(d): platform admin attaches center_admin at C to an existing account (SB)',
  pg_temp.sql_coa('PA', 2, 'C', 'center_admin', '+919000000807', 'E2E Tmp 1312', '00000000-0000-4000-8000-000000001312'),
  'center_inactive');
select is(pg_temp.call(pg_temp.sql_check('PA', 'C', 'staff')) #>> '{}', 'center_inactive',
  'AC-4(d): admin_check_assign(PA, C, staff) → center_inactive');
select * from pg_temp.expect('AC-4(d) / A-15: CA* (admin only of inactive C) creates staff at C',
  pg_temp.sql_coa('CA*', 3, 'C', 'staff', '+919000001310', 'E2E Tmp 1310', '00000000-0000-4000-8000-000000001310'),
  'forbidden');
select is(pg_temp.call(pg_temp.sql_check('CA*', 'C', 'staff')) #>> '{}', 'forbidden',
  'A-15: admin_check_assign(CA*, C, staff) → forbidden');

-- a removal made while C is inactive (2) -------------------------------------------------------------------
insert into pg_temp.t12_r values ('rm',
  pg_temp.call(format('select public.admin_remove_role(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                      pg_temp.fx('PA'), pg_temp.k(10), pg_temp.h(10), pg_temp.fx('ra:SC2@C'), 'E2E left while closed')));
select is((select r from pg_temp.t12_r where label = 'rm'),
  jsonb_build_object('ok', true, 'assignmentId', pg_temp.fx('ra:SC2@C')),
  'AC-4 / AC-10: the platform admin removes staff SC2 at inactive C → ok');
select ok((select revoked_at is not null from public.role_assignments where id = pg_temp.fx('ra:SC2@C')),
  'AC-4: SC2''s assignment at C is revoked');

-- reactivation restores (a)–(c) without re-assigning anyone (1 + 9) ----------------------------------------
select is(pg_temp.call(format('select public.admin_set_center_active(%L::uuid, %L::uuid, %L::text, %L::uuid, true, %L::text)',
                              pg_temp.fx('PA'), pg_temp.k(11), pg_temp.h(11), pg_temp.fx('C'), 'E2E reopening for test')),
  jsonb_build_object('ok', true, 'centerId', pg_temp.fx('C'), 'isActive', true), 'AC-4: the platform admin reactivates C');
select pg_temp."as"('SC');
select pg_temp.check_rows('select id from public.my_role_assignments', '{ra:SC@C}',
  'AC-4: after reactivation SC reads its staff@C row again (no re-assignment)');
select pg_temp.check_rows('select id from public.centers', '{C}',
  'AC-4: after reactivation SC reads C');
select pg_temp."as"('CA*');
select pg_temp.check_rows('select id from public.profiles', '{CA*,SC}',
  'AC-4: after reactivation CA* reads own + SC''s profile, not SC2 (removed while inactive)');
reset role;
select is(array(select private.user_center_ids(pg_temp.fx('CA*'), '{center_admin}')), array[pg_temp.fx('C')],
  'AC-4: after reactivation user_center_ids(CA*, center_admin) = {C}');
select is(private.actor_gate(pg_temp.fx('CA*')), 'center_admin',
  'AC-4: after reactivation actor_gate(CA*) = center_admin');
select pg_temp."as"('SC2');
select pg_temp.check_rows('select id from public.my_role_assignments', '{}',
  'AC-4: a removal made while C was inactive stays removed after reactivation (SC2 reads 0 rows)');
reset role;
select ok((select revoked_at is not null from public.role_assignments where id = pg_temp.fx('ra:SC2@C')),
  'AC-4: SC2''s assignment is still revoked after reactivation');
select is((select jsonb_build_object('total', count(*), 'active', count(*) filter (where revoked_at is null))
             from public.role_assignments where center_id = pg_temp.fx('C')),
  jsonb_build_object('total', (select total from pg_temp.t12_c), 'active', 2),
  'AC-4: no assignment was added at C by deactivation or reactivation (same rows; 2 active: CA*, SC)');
select is(pg_temp.call(pg_temp.sql_coa('PA', 4, 'C', 'staff', '+919000001311', 'E2E Tmp 1311',
                                       '00000000-0000-4000-8000-000000001311')) - 'assignmentId',
  jsonb_build_object('ok', true, 'userId', '00000000-0000-4000-8000-000000001311', 'existingAccount', false),
  'AC-4: after reactivation the platform admin can create staff at C again');

select * from finish();
rollback;
