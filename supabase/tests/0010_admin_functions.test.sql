-- 02 step 7 (M3 part 1): idempotency core + center functions.
-- Spec Data model → M3 (`private.idem_claim`, `private.idem_complete`, `private.actor_gate`,
-- `public.idempotent_response`, `public.admin_create_center`, `public.admin_set_center_active`).
-- AC-1, AC-2, AC-5 (SQL side), AC-12 (replay / idempotency_conflict), AC-16 (pending-PIN actor),
-- AC-20 (exactly 1 audit row per success, 0 on error, 0 after rollback).
-- Steps 8 and 9 append the account/role and reset sections to this file; this center section must stay green.
-- Step 7b (A-11..A-14) appends section "7b" (56 cases) after the center section; the 120 center cases are unchanged.
-- Step 8 (M3 part 2, A-11 / A-12 / A-15) appends section "8" (account / role functions); sections 7 and 7b unchanged.
-- Step 9 (M3 part 3) appends section "9" (admin_reset_pin, 92 cases); sections 7, 7b and 8 unchanged. Its single
-- [Uncertain: auth.sessions delete] line is the only one that depends on the spec's sessions-delete (fallback rule).
--
-- Calls run as service_role with service-role claims (as the console-admin Edge Function will), so a function
-- that reads auth.uid() instead of p_actor fails here. Business errors must RETURN {"ok":false,"code":…};
-- pg_temp.call turns an unexpected raise into {"raised": sqlstate, …} so the case reports not ok instead of
-- aborting. A missing function (42883) still aborts the file: that is the expected red before the build.
-- Fixtures and personas: test-utils/isolation_prelude.psql (M, S, CA, PA, T, CA*, centers A, B, C) plus
-- PP (platform_admin with must_change_pin) and PA2 (second platform admin). Test numbers +91 90000 010xx only.
begin;
create extension if not exists pgtap with schema extensions;
select plan(479);

\ir test-utils/isolation_prelude.psql

-- extra personas ------------------------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000001001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1001@users.wellnesspass.invalid', '919000001001'),
  ('00000000-0000-4000-8000-000000001002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-1002@users.wellnesspass.invalid', '919000001002');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000001001', 'E2E Iso Pending PA', '+919000001001'),
  ('00000000-0000-4000-8000-000000001002', 'E2E Iso Platform 2', '+919000001002');
insert into public.auth_pins (user_id, pin_hash, must_change_pin) values
  ('00000000-0000-4000-8000-000000001001', 'x', true),
  ('00000000-0000-4000-8000-000000001002', 'x', false);
insert into public.role_assignments (id, user_id, role, center_id) values
  ('00000000-0000-4000-8000-00000000b001', '00000000-0000-4000-8000-000000001001', 'platform_admin', null),
  ('00000000-0000-4000-8000-00000000b002', '00000000-0000-4000-8000-000000001002', 'platform_admin', null);
-- X: an active center that this file deactivates and reactivates
insert into public.centers (id, slug, name, is_active) values
  ('00000000-0000-4000-8000-0000000c1010', 'e2e-tmp-t10-x', 'E2E Tmp 1010', true);
insert into pg_temp.iso_fx (label, id) values
  ('PP',  '00000000-0000-4000-8000-000000001001'),
  ('PA2', '00000000-0000-4000-8000-000000001002'),
  ('X',   '00000000-0000-4000-8000-0000000c1010');

-- helpers -------------------------------------------------------------------------------------------------
-- request key n → fixed uuid; request hash n → 64 lowercase hex (sha256), as console-admin will send
create function pg_temp.k(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000e' || lpad(p_n::text, 4, '0'))::uuid $$;
create function pg_temp.h(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t10-request-' || p_n, 'UTF8')), 'hex') $$;

-- run one statement returning a single jsonb as service_role; unexpected raise → {"raised": …}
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

create function pg_temp.sql_create(p_actor text, p_key int, p_hash int, p_name text, p_slug text,
                                   p_location text, p_tz text) returns text language sql as $$
  select format('select public.admin_create_center(%L::uuid, %L::uuid, %L::text, %L::text, %L::text, %L::text, %L::text)',
                pg_temp.fx(p_actor), pg_temp.k(p_key), pg_temp.h(p_hash), p_name, p_slug, p_location, p_tz) $$;

create function pg_temp.sql_set(p_actor text, p_key int, p_hash int, p_center uuid, p_active boolean,
                                p_reason text) returns text language sql as $$
  select format('select public.admin_set_center_active(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::boolean, %L::text)',
                pg_temp.fx(p_actor), pg_temp.k(p_key), pg_temp.h(p_hash), p_center, p_active, p_reason) $$;

-- fingerprint of everything a center function may write (idempotency_keys optional, see expect())
create function pg_temp.state(p_idem boolean) returns text language sql as $$
  select concat_ws(' | ',
    'centers ' || (select count(*) from public.centers),
    'centers md5 ' || (select md5(coalesce(string_agg(c::text, ',' order by c.id), '')) from public.centers c),
    'audit ' || (select count(*) from public.audit_events),
    case when p_idem then 'idem ' || (select count(*) from public.idempotency_keys) end) $$;

-- 2 TAP lines: exact error body, then "nothing written". p_idem = also no idempotency row: true where the spec
-- puts the check before idem_claim (gate, authZ, format validation, replay conflict); false where the code may
-- be decided after the claim (slug_taken / name_taken via unique_violation, not_found / no_change).
create function pg_temp.expect(p_desc text, p_sql text, p_code text, p_idem boolean) returns setof text
language plpgsql as $$
declare s0 text; r jsonb;
begin
  s0 := pg_temp.state(p_idem);
  r := pg_temp.call(p_sql);
  return next is(r, jsonb_build_object('ok', false, 'code', p_code), p_desc || ' → ' || p_code);
  return next is(pg_temp.state(p_idem), s0, p_desc || ': writes nothing'
    || case when p_idem then ' (no centers, audit or idempotency rows)' else ' (no centers or audit rows)' end);
end $$;

create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE') $$;
create function pg_temp.returns_of(p_sig text) returns text language sql stable as $$
  select (case when p.proretset then 'setof ' else '' end) || format_type(p.prorettype, null)
    from pg_proc p where p.oid = to_regprocedure(p_sig) $$;

create temp table t10_fns (sig text primary key);
insert into pg_temp.t10_fns (sig) values
  ('private.idem_claim(uuid, uuid, text, text)'),
  ('private.idem_complete(uuid, uuid, jsonb)'),
  ('private.actor_gate(uuid)'),
  ('public.idempotent_response(uuid, uuid, text)'),
  ('public.admin_create_center(uuid, uuid, text, text, text, text, text)'),
  ('public.admin_set_center_active(uuid, uuid, text, uuid, boolean, text)');

create temp table t10_r (label text primary key, r jsonb);
create temp table t10_audit0 as select count(*) as n from public.audit_events;

-- catalog: signatures, attributes, EXECUTE (10) -----------------------------------------------------------
select is(pg_temp.returns_of('private.idem_claim(uuid, uuid, text, text)'), 'jsonb',
  'private.idem_claim(p_actor uuid, p_key uuid, p_action text, p_hash text) returns jsonb');
select ok(to_regprocedure('private.idem_complete(uuid, uuid, jsonb)') is not null,
  'private.idem_complete(p_actor uuid, p_key uuid, p_response jsonb) exists');
select is(pg_temp.returns_of('private.actor_gate(uuid)'), 'text', 'private.actor_gate(p_actor uuid) returns text');
select is(pg_temp.returns_of('public.idempotent_response(uuid, uuid, text)'), 'jsonb',
  'public.idempotent_response(p_actor, p_request_id, p_request_hash) returns jsonb');
select is(pg_temp.returns_of('public.admin_create_center(uuid, uuid, text, text, text, text, text)'), 'jsonb',
  'public.admin_create_center(p_actor, p_request_id, p_request_hash, p_name, p_slug, p_location, p_timezone) returns jsonb');
select is(pg_temp.returns_of('public.admin_set_center_active(uuid, uuid, text, uuid, boolean, text)'), 'jsonb',
  'public.admin_set_center_active(p_actor, p_request_id, p_request_hash, p_center_id, p_active, p_reason) returns jsonb');
select is_empty($$
  select f.sig from pg_temp.t10_fns f left join pg_proc p on p.oid = to_regprocedure(f.sig)
   where p.oid is null
      or not (p.prosecdef and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
              and coalesce(p.proconfig @> array['search_path=""'], false))
$$, 'M3 step-7 functions exist and are plpgsql, SECURITY DEFINER, search_path '''' (missing or wrong listed)');
select is_empty($$
  select f.sig from pg_temp.t10_fns f
   where to_regprocedure(f.sig) is null
      or not has_function_privilege('service_role', to_regprocedure(f.sig), 'EXECUTE')
      or has_function_privilege('anon', to_regprocedure(f.sig), 'EXECUTE')
      or has_function_privilege('authenticated', to_regprocedure(f.sig), 'EXECUTE')
      or pg_temp.public_execute(to_regprocedure(f.sig))
$$, 'M3 step-7 functions: EXECUTE for service_role only (not public, anon, authenticated)');
set local role anon;
select throws_ok($$ select public.admin_create_center(gen_random_uuid(), gen_random_uuid(), repeat('a', 64),
                    'E2E Tmp 1099', 'e2e-tmp-t10-99', null, 'Asia/Kolkata') $$,
  '42501', null, 'anon EXECUTE admin_create_center → 42501');
reset role;
select pg_temp."as"('PA');
select throws_ok($$ select public.admin_create_center(gen_random_uuid(), gen_random_uuid(), repeat('a', 64),
                    'E2E Tmp 1099', 'e2e-tmp-t10-99', null, 'Asia/Kolkata') $$,
  '42501', null, 'authenticated (even a platform admin) EXECUTE admin_create_center → 42501');
reset role;

-- AC-1 create ok (7) --------------------------------------------------------------------------------------
insert into pg_temp.t10_r values ('create1',
  pg_temp.call(pg_temp.sql_create('PA', 1, 1, 'E2E Tmp 1001', 'e2e-tmp-t10-1', 'E2E Test Street 1', 'Asia/Kolkata')));
select is((select r - 'centerId' from pg_temp.t10_r where label = 'create1'),
  '{"ok": true, "slug": "e2e-tmp-t10-1"}'::jsonb, 'AC-1: create → {ok:true, centerId, slug}');
select is((select r ->> 'centerId' from pg_temp.t10_r where label = 'create1'),
  (select id::text from public.centers where slug = 'e2e-tmp-t10-1'), 'AC-1: response centerId = the new center id');
select is((select jsonb_build_object('name', name, 'location', location, 'timezone', timezone,
                                     'is_active', is_active, 'deactivated_at', deactivated_at)
             from public.centers where slug = 'e2e-tmp-t10-1'),
  jsonb_build_object('name', 'E2E Tmp 1001', 'location', 'E2E Test Street 1', 'timezone', 'Asia/Kolkata',
                     'is_active', true, 'deactivated_at', null),
  'AC-1: the center row is active with the given name, location and timezone');
select pg_temp."as"('PA');
select is((select count(*)::int from public.centers where slug = 'e2e-tmp-t10-1'), 1,
  'AC-1: the platform admin lists the new center through RLS');
reset role;
select is((select count(*)::int from public.audit_events
            where object_id = (select id from public.centers where slug = 'e2e-tmp-t10-1')), 1,
  'AC-1 / AC-20: exactly 1 audit row for the new center');
select is((select to_jsonb(a) - 'id' - 'occurred_at' - 'before' from public.audit_events a
            where a.object_id = (select id from public.centers where slug = 'e2e-tmp-t10-1') order by a.id limit 1),
  (select jsonb_build_object('actor_id', pg_temp.fx('PA'), 'actor_role', 'platform_admin', 'action', 'center.created',
            'object_type', 'center', 'object_id', c.id, 'center_id', c.id, 'reason', null,
            'after', jsonb_build_object('slug', 'e2e-tmp-t10-1', 'name', 'E2E Tmp 1001', 'location', 'E2E Test Street 1',
                                        'timezone', 'Asia/Kolkata', 'is_active', true),
            'request_id', pg_temp.k(1))
     from public.centers c where c.slug = 'e2e-tmp-t10-1'),
  'AC-1: center.created row: actor, platform_admin, center/id, center_id, reason null, request_id, after = {slug,name,location,timezone,is_active} only');
select is((select jsonb_build_object('hash', request_hash, 'response', response) from public.idempotency_keys
            where actor_id = pg_temp.fx('PA') and key = pg_temp.k(1)),
  jsonb_build_object('hash', pg_temp.h(1), 'response', (select r from pg_temp.t10_r where label = 'create1')),
  'AC-12: idem_complete stored the final response under (actor, key) with the request hash');

-- AC-1 create errors (18) ---------------------------------------------------------------------------------
select * from pg_temp.expect('create name " A " (1 char after trim)',
  pg_temp.sql_create('PA', 11, 11, ' A ', 'e2e-tmp-t10-11', null, 'Asia/Kolkata'), 'invalid_name', true);
select * from pg_temp.expect('create name of 81 chars',
  pg_temp.sql_create('PA', 12, 12, 'E2E Tmp ' || repeat('n', 73), 'e2e-tmp-t10-12', null, 'Asia/Kolkata'), 'invalid_name', true);
select * from pg_temp.expect('create slug "ab" (format)',
  pg_temp.sql_create('PA', 13, 13, 'E2E Tmp 1013', 'ab', null, 'Asia/Kolkata'), 'invalid_slug', true);
select * from pg_temp.expect('create slug "Bad-Slug" (format)',
  pg_temp.sql_create('PA', 14, 14, 'E2E Tmp 1014', 'Bad-Slug', null, 'Asia/Kolkata'), 'invalid_slug', true);
select * from pg_temp.expect('create slug "demo" (reserved)',
  pg_temp.sql_create('PA', 15, 15, 'E2E Tmp 1015', 'demo', null, 'Asia/Kolkata'), 'invalid_slug', true);
select * from pg_temp.expect('create timezone "Mars/Olympus"',
  pg_temp.sql_create('PA', 16, 16, 'E2E Tmp 1016', 'e2e-tmp-t10-16', null, 'Mars/Olympus'), 'invalid_timezone', true);
select * from pg_temp.expect('create slug of active center A',
  pg_temp.sql_create('PA', 17, 17, 'E2E Tmp 1017', 'e2e-iso-a', null, 'Asia/Kolkata'), 'slug_taken', false);
select * from pg_temp.expect('create slug of inactive center C (never reused)',
  pg_temp.sql_create('PA', 18, 18, 'E2E Tmp 1018', 'e2e-iso-c', null, 'Asia/Kolkata'), 'slug_taken', false);
select * from pg_temp.expect('create name " e2e iso b " (case/trim-insensitive duplicate)',
  pg_temp.sql_create('PA', 19, 19, ' e2e iso b ', 'e2e-tmp-t10-19', null, 'Asia/Kolkata'), 'name_taken', false);

-- AC-2 deactivate / reactivate ok + replay (10) -----------------------------------------------------------
insert into pg_temp.t10_r values ('deact',
  pg_temp.call(pg_temp.sql_set('PA', 2, 2, pg_temp.fx('X'), false, 'E2E closing for test')));
select is((select r from pg_temp.t10_r where label = 'deact'),
  jsonb_build_object('ok', true, 'centerId', pg_temp.fx('X'), 'isActive', false),
  'AC-2: deactivate → {ok:true, centerId, isActive:false}');
select is((select jsonb_build_object('is_active', is_active, 'deactivated_at_set', deactivated_at is not null)
             from public.centers where id = pg_temp.fx('X')),
  '{"is_active": false, "deactivated_at_set": true}'::jsonb, 'AC-2: deactivate sets is_active=false and deactivated_at');
select is((select count(*)::int from public.audit_events where object_id = pg_temp.fx('X') and action = 'center.deactivated'), 1,
  'AC-2 / AC-20: exactly 1 center.deactivated row');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a
            where a.object_id = pg_temp.fx('X') and a.action = 'center.deactivated' order by a.id limit 1),
  jsonb_build_object('actor_id', pg_temp.fx('PA'), 'actor_role', 'platform_admin', 'action', 'center.deactivated',
    'object_type', 'center', 'object_id', pg_temp.fx('X'), 'center_id', pg_temp.fx('X'), 'reason', 'E2E closing for test',
    'before', '{"is_active": true}'::jsonb, 'after', '{"is_active": false}'::jsonb, 'request_id', pg_temp.k(2)),
  'AC-2: center.deactivated row: actor, platform_admin, center/id, center_id, reason, before/after {is_active}, request_id');
create temp table t10_x as select deactivated_at from public.centers where id = '00000000-0000-4000-8000-0000000c1010';
select is(pg_temp.call(pg_temp.sql_set('PA', 2, 2, pg_temp.fx('X'), false, 'E2E closing for test')),
  (select r from pg_temp.t10_r where label = 'deact'),
  'AC-12: replaying the deactivate (same key + hash) returns the stored response, not no_change');
select is((select jsonb_build_object(
             'audit', (select count(*) from public.audit_events where object_id = pg_temp.fx('X')),
             'idem', (select count(*) from public.idempotency_keys where actor_id = pg_temp.fx('PA') and key = pg_temp.k(2)),
             'deactivated_at_unchanged', (select c.deactivated_at = t.deactivated_at
                                            from public.centers c, pg_temp.t10_x t where c.id = pg_temp.fx('X')))),
  '{"audit": 1, "idem": 1, "deactivated_at_unchanged": true}'::jsonb,
  'AC-12: the replay writes nothing (still 1 audit row, 1 idempotency row, deactivated_at unchanged)');
insert into pg_temp.t10_r values ('react',
  pg_temp.call(pg_temp.sql_set('PA', 3, 3, pg_temp.fx('X'), true, 'E2E reopening for test')));
select is((select r from pg_temp.t10_r where label = 'react'),
  jsonb_build_object('ok', true, 'centerId', pg_temp.fx('X'), 'isActive', true),
  'AC-2: reactivate → {ok:true, centerId, isActive:true}');
select is((select jsonb_build_object('is_active', is_active, 'deactivated_at', deactivated_at)
             from public.centers where id = pg_temp.fx('X')),
  '{"is_active": true, "deactivated_at": null}'::jsonb, 'AC-2: reactivate sets is_active=true and clears deactivated_at');
select is((select count(*)::int from public.audit_events where object_id = pg_temp.fx('X') and action = 'center.reactivated'), 1,
  'AC-2 / AC-20: exactly 1 center.reactivated row');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a
            where a.object_id = pg_temp.fx('X') and a.action = 'center.reactivated' order by a.id limit 1),
  jsonb_build_object('actor_id', pg_temp.fx('PA'), 'actor_role', 'platform_admin', 'action', 'center.reactivated',
    'object_type', 'center', 'object_id', pg_temp.fx('X'), 'center_id', pg_temp.fx('X'), 'reason', 'E2E reopening for test',
    'before', '{"is_active": false}'::jsonb, 'after', '{"is_active": true}'::jsonb, 'request_id', pg_temp.k(3)),
  'AC-2: center.reactivated row: actor, platform_admin, center/id, center_id, reason, before/after {is_active}, request_id');

-- AC-2 errors (16) ----------------------------------------------------------------------------------------
select * from pg_temp.expect('deactivate X with reason null',
  pg_temp.sql_set('PA', 21, 21, pg_temp.fx('X'), false, null), 'reason_required', true);
select * from pg_temp.expect('deactivate X with reason "ab"',
  pg_temp.sql_set('PA', 22, 22, pg_temp.fx('X'), false, 'ab'), 'reason_required', true);
select * from pg_temp.expect('deactivate X with reason "   ab   " (2 chars after trim)',
  pg_temp.sql_set('PA', 23, 23, pg_temp.fx('X'), false, '   ab   '), 'reason_required', true);
select * from pg_temp.expect('deactivate X with a 201-char reason',
  pg_temp.sql_set('PA', 24, 24, pg_temp.fx('X'), false, repeat('r', 201)), 'reason_required', true);
select * from pg_temp.expect('reactivate C with reason "ab"',
  pg_temp.sql_set('PA', 25, 25, pg_temp.fx('C'), true, 'ab'), 'reason_required', true);
select * from pg_temp.expect('deactivate inactive C',
  pg_temp.sql_set('PA', 26, 26, pg_temp.fx('C'), false, 'E2E closing again'), 'no_change', false);
select * from pg_temp.expect('reactivate active X',
  pg_temp.sql_set('PA', 27, 27, pg_temp.fx('X'), true, 'E2E reopening again'), 'no_change', false);
select * from pg_temp.expect('deactivate an unknown center id',
  pg_temp.sql_set('PA', 28, 28, '00000000-0000-4000-8000-0000000cdead', false, 'E2E closing unknown'), 'not_found', false);

-- AC-5 only a platform admin may create / deactivate / reactivate (24) ------------------------------------
select * from pg_temp.expect('AC-5: CA create',  pg_temp.sql_create('CA', 31, 31, 'E2E Tmp 1031', 'e2e-tmp-t10-31', null, 'Asia/Kolkata'), 'forbidden', true);
select * from pg_temp.expect('AC-5: CA deactivate X', pg_temp.sql_set('CA', 32, 32, pg_temp.fx('X'), false, 'E2E closing for test'), 'forbidden', true);
select * from pg_temp.expect('AC-5: CA reactivate C', pg_temp.sql_set('CA', 33, 33, pg_temp.fx('C'), true, 'E2E reopening for test'), 'forbidden', true);
select * from pg_temp.expect('AC-5: S create',   pg_temp.sql_create('S', 34, 34, 'E2E Tmp 1034', 'e2e-tmp-t10-34', null, 'Asia/Kolkata'), 'forbidden', true);
select * from pg_temp.expect('AC-5: S deactivate X',  pg_temp.sql_set('S', 35, 35, pg_temp.fx('X'), false, 'E2E closing for test'), 'forbidden', true);
select * from pg_temp.expect('AC-5: S reactivate C',  pg_temp.sql_set('S', 36, 36, pg_temp.fx('C'), true, 'E2E reopening for test'), 'forbidden', true);
select * from pg_temp.expect('AC-5: M create',   pg_temp.sql_create('M', 37, 37, 'E2E Tmp 1037', 'e2e-tmp-t10-37', null, 'Asia/Kolkata'), 'forbidden', true);
select * from pg_temp.expect('AC-5: M deactivate X',  pg_temp.sql_set('M', 38, 38, pg_temp.fx('X'), false, 'E2E closing for test'), 'forbidden', true);
select * from pg_temp.expect('AC-5: M reactivate C',  pg_temp.sql_set('M', 39, 39, pg_temp.fx('C'), true, 'E2E reopening for test'), 'forbidden', true);
select * from pg_temp.expect('AC-5: CA* (admin of inactive C) create', pg_temp.sql_create('CA*', 40, 40, 'E2E Tmp 1040', 'e2e-tmp-t10-40', null, 'Asia/Kolkata'), 'forbidden', true);
select * from pg_temp.expect('AC-5: CA* deactivate X', pg_temp.sql_set('CA*', 41, 41, pg_temp.fx('X'), false, 'E2E closing for test'), 'forbidden', true);
select * from pg_temp.expect('AC-5: CA* reactivate C', pg_temp.sql_set('CA*', 42, 42, pg_temp.fx('C'), true, 'E2E reopening for test'), 'forbidden', true);

-- AC-16 pending-PIN actor, and gate before validation (12) ------------------------------------------------
select * from pg_temp.expect('AC-16: pending platform admin create', pg_temp.sql_create('PP', 51, 51, 'E2E Tmp 1051', 'e2e-tmp-t10-51', null, 'Asia/Kolkata'), 'pin_change_required', true);
select * from pg_temp.expect('AC-16: pending platform admin deactivate X', pg_temp.sql_set('PP', 52, 52, pg_temp.fx('X'), false, 'E2E closing for test'), 'pin_change_required', true);
select * from pg_temp.expect('AC-16: pending platform admin reactivate C', pg_temp.sql_set('PP', 53, 53, pg_temp.fx('C'), true, 'E2E reopening for test'), 'pin_change_required', true);
select * from pg_temp.expect('AC-16: pending staff T create', pg_temp.sql_create('T', 54, 54, 'E2E Tmp 1054', 'e2e-tmp-t10-54', null, 'Asia/Kolkata'), 'pin_change_required', true);
select * from pg_temp.expect('gate before validation: pending platform admin with slug "demo"', pg_temp.sql_create('PP', 55, 55, 'E2E Tmp 1055', 'demo', null, 'Asia/Kolkata'), 'pin_change_required', true);
select * from pg_temp.expect('gate before validation: member with name " A "', pg_temp.sql_create('M', 56, 56, ' A ', 'e2e-tmp-t10-56', null, 'Asia/Kolkata'), 'forbidden', true);

-- AC-12 idempotency (18) ----------------------------------------------------------------------------------
insert into pg_temp.t10_r values ('create4',
  pg_temp.call(pg_temp.sql_create('PA', 4, 4, 'E2E Tmp 1004', 'e2e-tmp-t10-4', null, 'Asia/Kolkata')));
select is((select r - 'centerId' from pg_temp.t10_r where label = 'create4'),
  '{"ok": true, "slug": "e2e-tmp-t10-4"}'::jsonb, 'AC-12 setup: create with key 4 → ok');
select is(pg_temp.call(pg_temp.sql_create('PA', 4, 4, 'E2E Tmp 1004', 'e2e-tmp-t10-4', null, 'Asia/Kolkata')),
  (select r from pg_temp.t10_r where label = 'create4'),
  'AC-12: same key + same hash → the first response (same centerId), not slug_taken');
select is((select jsonb_build_object(
             'centers', (select count(*) from public.centers where slug = 'e2e-tmp-t10-4'),
             'audit', (select count(*) from public.audit_events where request_id = pg_temp.k(4)))),
  '{"centers": 1, "audit": 1}'::jsonb, 'AC-12: after the replay still 1 center and 1 audit row for key 4');
select * from pg_temp.expect('AC-12: create, same key 4 + different hash (other body)',
  pg_temp.sql_create('PA', 4, 5, 'E2E Tmp 1005', 'e2e-tmp-t10-5', null, 'Asia/Kolkata'), 'idempotency_conflict', true);
select * from pg_temp.expect('AC-12: deactivate reusing key 2 with a different hash',
  pg_temp.sql_set('PA', 2, 6, pg_temp.fx('X'), false, 'E2E closing for test'), 'idempotency_conflict', true);
insert into pg_temp.t10_r values ('pa2_create',
  pg_temp.call(pg_temp.sql_create('PA2', 4, 5, 'E2E Tmp 1005', 'e2e-tmp-t10-5', null, 'Asia/Kolkata')));
select is((select r - 'centerId' from pg_temp.t10_r where label = 'pa2_create'),
  '{"ok": true, "slug": "e2e-tmp-t10-5"}'::jsonb, 'AC-12: keys are per actor: another platform admin may use key 4');
select is((select count(*)::int from public.audit_events where actor_id = pg_temp.fx('PA2') and request_id = pg_temp.k(4)), 1,
  'AC-12 / AC-20: the second actor''s create wrote exactly 1 audit row');
select is(pg_temp.call(format('select public.idempotent_response(%L::uuid, %L::uuid, %L::text)', pg_temp.fx('PA'), pg_temp.k(4), pg_temp.h(4))),
  (select r from pg_temp.t10_r where label = 'create4'), 'idempotent_response: same key + hash → stored response');
select is(pg_temp.call(format('select public.idempotent_response(%L::uuid, %L::uuid, %L::text)', pg_temp.fx('PA'), pg_temp.k(4), pg_temp.h(5))),
  '{"ok": false, "code": "idempotency_conflict"}'::jsonb, 'idempotent_response: same key + other hash → idempotency_conflict');
select is(pg_temp.call(format('select public.idempotent_response(%L::uuid, %L::uuid, %L::text)', pg_temp.fx('PA'), pg_temp.k(98), pg_temp.h(4))),
  null::jsonb, 'idempotent_response: unknown key → null');
select is(pg_temp.call(format('select public.idempotent_response(%L::uuid, %L::uuid, %L::text)', pg_temp.fx('PA2'), pg_temp.k(1), pg_temp.h(1))),
  null::jsonb, 'idempotent_response: another actor''s key → null (keys are per actor)');
select is(pg_temp.call(format('select private.idem_claim(%L::uuid, %L::uuid, %L::text, %L::text)', pg_temp.fx('PA'), pg_temp.k(9), 'center.create', pg_temp.h(9))),
  null::jsonb, 'idem_claim: fresh key → null (proceed)');
select is(pg_temp.call(format('select to_jsonb(pg_typeof(private.idem_complete(%L::uuid, %L::uuid, %L::jsonb))::text)',
                              pg_temp.fx('PA'), pg_temp.k(9), '{"ok": true, "probe": 9}')) ? 'raised',
  false, 'idem_complete: stores a response without raising');
select is(pg_temp.call(format('select private.idem_claim(%L::uuid, %L::uuid, %L::text, %L::text)', pg_temp.fx('PA'), pg_temp.k(9), 'center.create', pg_temp.h(9))),
  '{"ok": true, "probe": 9}'::jsonb, 'idem_claim: same action + hash → the stored response');
select is(pg_temp.call(format('select private.idem_claim(%L::uuid, %L::uuid, %L::text, %L::text)', pg_temp.fx('PA'), pg_temp.k(9), 'center.create', pg_temp.h(10))),
  '{"ok": false, "code": "idempotency_conflict"}'::jsonb, 'idem_claim: same action + other hash → idempotency_conflict');
select is(pg_temp.call(format('select private.idem_claim(%L::uuid, %L::uuid, %L::text, %L::text)', pg_temp.fx('PA'), pg_temp.k(9), 'center.deactivate', pg_temp.h(9))),
  '{"ok": false, "code": "idempotency_conflict"}'::jsonb, 'idem_claim: other action + same hash → idempotency_conflict');
select is((select jsonb_build_object('n', count(*), 'response', min(response::text)::jsonb) from public.idempotency_keys
            where actor_id = pg_temp.fx('PA') and key = pg_temp.k(9)),
  '{"n": 1, "response": {"ok": true, "probe": 9}}'::jsonb, 'idem_claim / idem_complete: one row per (actor, key), response kept');
select is((select count(*)::int from public.audit_events where request_id = pg_temp.k(9)), 0,
  'idem_* helpers write no audit rows');

-- AC-20 rollback (2) --------------------------------------------------------------------------------------
-- the probe sequence is not transactional, so it survives the rollback and proves the call succeeded inside it
create temp sequence t10_ac20_seen;
savepoint ac20;
do $$
declare r jsonb;
begin
  r := pg_temp.call(pg_temp.sql_create('PA', 60, 60, 'E2E Tmp 1060', 'e2e-tmp-t10-60', null, 'Asia/Kolkata'));
  if (r ->> 'ok') = 'true'
     and (select count(*) from public.centers where slug = 'e2e-tmp-t10-60') = 1
     and (select count(*) from public.audit_events where request_id = pg_temp.k(60)) = 1 then
    perform nextval('pg_temp.t10_ac20_seen');
  end if;
end $$;
rollback to savepoint ac20;
select ok((select is_called from pg_temp.t10_ac20_seen),
  'AC-20 precondition: inside the savepoint the create returned ok and wrote 1 center + 1 audit row');
select is((select jsonb_build_object(
             'centers', (select count(*) from public.centers where slug = 'e2e-tmp-t10-60'),
             'audit', (select count(*) from public.audit_events where request_id = pg_temp.k(60)),
             'idem', (select count(*) from public.idempotency_keys where key = pg_temp.k(60)))),
  '{"centers": 0, "audit": 0, "idem": 0}'::jsonb, 'AC-20: after rollback 0 centers, 0 audit rows, 0 idempotency rows');

-- AC-20 totals (1) ----------------------------------------------------------------------------------------
select is((select count(*)::int from public.audit_events) - (select n::int from pg_temp.t10_audit0), 5,
  'AC-20: the center section wrote exactly 5 audit rows (create 1, deactivate, reactivate, create 4, PA2 create); none for any error or replay');

-- ===================================================================================================== 7b ===
-- Step 7b (architect A-11..A-14; spec M3 amended: order (0)–(7), state-dependent codes stored and replayed).
-- Red drivers: null p_center_id → invalid_request before the claim (A-12(4)); name / location matching the M2
-- audit patterns → invalid_name / invalid_request before the claim (A-13). Every other case pins behaviour
-- confirmed in A-11 / A-12 and is expected green on 4f22a00. Keys 7xx, slugs e2e-tmp-t10-7xx, names E2E Tmp 17xx.
-- Y: an inactive center used by the A-11 replay cases (C stays inactive for later sections).
insert into public.centers (id, slug, name, is_active) values
  ('00000000-0000-4000-8000-0000000c1011', 'e2e-tmp-t10-y', 'E2E Tmp 1011', false);
insert into pg_temp.iso_fx (label, id) values ('Y', '00000000-0000-4000-8000-0000000c1011');

-- raw builders: actor, key and hash passed as values (null / malformed allowed)
create function pg_temp.sql_create_raw(p_actor uuid, p_key uuid, p_hash text, p_name text, p_slug text,
                                       p_location text, p_tz text) returns text language sql as $$
  select format('select public.admin_create_center(%L::uuid, %L::uuid, %L::text, %L::text, %L::text, %L::text, %L::text)',
                p_actor, p_key, p_hash, p_name, p_slug, p_location, p_tz) $$;
create function pg_temp.sql_set_raw(p_actor uuid, p_key uuid, p_hash text, p_center uuid, p_active boolean,
                                    p_reason text) returns text language sql as $$
  select format('select public.admin_set_center_active(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::boolean, %L::text)',
                p_actor, p_key, p_hash, p_center, p_active, p_reason) $$;

-- 7b red drivers (10) ---------------------------------------------------------------------------------------
select * from pg_temp.expect('7b A-12(4): set_center_active with null p_center_id',
  pg_temp.sql_set('PA', 701, 701, null, false, 'E2E closing for test'), 'invalid_request', true);
select * from pg_temp.expect('7b A-13: create name "E2E +919000001099" (audit phone pattern)',
  pg_temp.sql_create('PA', 702, 702, 'E2E +919000001099', 'e2e-tmp-t10-702', null, 'Asia/Kolkata'), 'invalid_name', true);
select * from pg_temp.expect('7b A-13: create name containing "$2b$" (audit hash pattern)',
  pg_temp.sql_create('PA', 703, 703, 'E2E Tmp $2b$ 1703', 'e2e-tmp-t10-703', null, 'Asia/Kolkata'), 'invalid_name', true);
select * from pg_temp.expect('7b A-13: create location "Lawspet +919000001099" (audit phone pattern)',
  pg_temp.sql_create('PA', 704, 704, 'E2E Tmp 1704', 'e2e-tmp-t10-704', 'Lawspet +919000001099', 'Asia/Kolkata'), 'invalid_request', true);
select * from pg_temp.expect('7b A-13: create location containing "$2b$" (audit hash pattern)',
  pg_temp.sql_create('PA', 705, 705, 'E2E Tmp 1705', 'e2e-tmp-t10-705', 'E2E Street $2b$ 5', 'Asia/Kolkata'), 'invalid_request', true);

-- 7b guards A-12(1): malformed actor / key / hash → invalid_request, not stored, before the replay (24) --------
select * from pg_temp.expect('7b A-12(1): create with null p_actor',
  pg_temp.sql_create_raw(null, pg_temp.k(711), pg_temp.h(711), 'E2E Tmp 1711', 'e2e-tmp-t10-711', null, 'Asia/Kolkata'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1): create with null p_request_id',
  pg_temp.sql_create_raw(pg_temp.fx('PA'), null, pg_temp.h(712), 'E2E Tmp 1712', 'e2e-tmp-t10-712', null, 'Asia/Kolkata'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1): create with null p_request_hash',
  pg_temp.sql_create_raw(pg_temp.fx('PA'), pg_temp.k(713), null, 'E2E Tmp 1713', 'e2e-tmp-t10-713', null, 'Asia/Kolkata'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1): create with an uppercase hash',
  pg_temp.sql_create_raw(pg_temp.fx('PA'), pg_temp.k(714), upper(pg_temp.h(714)), 'E2E Tmp 1714', 'e2e-tmp-t10-714', null, 'Asia/Kolkata'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1): create with a 63-char hash',
  pg_temp.sql_create_raw(pg_temp.fx('PA'), pg_temp.k(715), left(pg_temp.h(715), 63), 'E2E Tmp 1715', 'e2e-tmp-t10-715', null, 'Asia/Kolkata'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1): set_center_active with null p_actor',
  pg_temp.sql_set_raw(null, pg_temp.k(716), pg_temp.h(716), pg_temp.fx('X'), false, 'E2E closing for test'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1): set_center_active with null p_request_id',
  pg_temp.sql_set_raw(pg_temp.fx('PA'), null, pg_temp.h(717), pg_temp.fx('X'), false, 'E2E closing for test'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1): set_center_active with null p_request_hash',
  pg_temp.sql_set_raw(pg_temp.fx('PA'), pg_temp.k(718), null, pg_temp.fx('X'), false, 'E2E closing for test'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1): set_center_active with an uppercase hash',
  pg_temp.sql_set_raw(pg_temp.fx('PA'), pg_temp.k(719), upper(pg_temp.h(719)), pg_temp.fx('X'), false, 'E2E closing for test'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1): set_center_active with a 63-char hash',
  pg_temp.sql_set_raw(pg_temp.fx('PA'), pg_temp.k(740), left(pg_temp.h(740), 63), pg_temp.fx('X'), false, 'E2E closing for test'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1) before replay: create with stored key 1 + its hash uppercased (not the stored response, not idempotency_conflict)',
  pg_temp.sql_create_raw(pg_temp.fx('PA'), pg_temp.k(1), upper(pg_temp.h(1)), 'E2E Tmp 1001', 'e2e-tmp-t10-1', 'E2E Test Street 1', 'Asia/Kolkata'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(1) before replay: set_center_active with stored key 2 + its hash cut to 63 chars',
  pg_temp.sql_set_raw(pg_temp.fx('PA'), pg_temp.k(2), left(pg_temp.h(2), 63), pg_temp.fx('X'), false, 'E2E closing for test'), 'invalid_request', true);

-- 7b guards A-12(2): null p_active, location length (6) ----------------------------------------------------
select * from pg_temp.expect('7b A-12(2): set_center_active with null p_active',
  pg_temp.sql_set('PA', 741, 741, pg_temp.fx('X'), null, 'E2E closing for test'), 'invalid_request', true);
select * from pg_temp.expect('7b A-12(2): create with a 201-char location',
  pg_temp.sql_create('PA', 742, 742, 'E2E Tmp 1742', 'e2e-tmp-t10-742', 'E2E ' || repeat('l', 197), 'Asia/Kolkata'), 'invalid_request', true);
insert into pg_temp.t10_r values ('loc200',
  pg_temp.call(pg_temp.sql_create('PA', 743, 743, 'E2E Tmp 1743', 'e2e-tmp-t10-743', 'E2E ' || repeat('l', 196), 'Asia/Kolkata')));
select is((select r - 'centerId' from pg_temp.t10_r where label = 'loc200'),
  '{"ok": true, "slug": "e2e-tmp-t10-743"}'::jsonb, '7b A-12(2): create with a 200-char location → ok');
select is((select char_length(location) from public.centers where slug = 'e2e-tmp-t10-743'), 200,
  '7b A-12(2): the 200-char location is stored as passed');

-- 7b guards A-12(3): null timezone → Asia/Kolkata in SQL (2) -----------------------------------------------
insert into pg_temp.t10_r values ('tznull',
  pg_temp.call(pg_temp.sql_create('PA', 744, 744, 'E2E Tmp 1744', 'e2e-tmp-t10-744', null, null)));
select is((select r - 'centerId' from pg_temp.t10_r where label = 'tznull'),
  '{"ok": true, "slug": "e2e-tmp-t10-744"}'::jsonb, '7b A-12(3): create with null p_timezone → ok');
select is((select jsonb_build_object('timezone', c.timezone,
                                     'audit_timezone', (select a.after ->> 'timezone' from public.audit_events a
                                                         where a.object_id = c.id and a.action = 'center.created'))
             from public.centers c where c.slug = 'e2e-tmp-t10-744'),
  '{"timezone": "Asia/Kolkata", "audit_timezone": "Asia/Kolkata"}'::jsonb,
  '7b A-12(3): null p_timezone → center and center.created row carry Asia/Kolkata (the single default)');

-- 7b guard A-12(5): a claimed key without a stored response raises (1) -------------------------------------
insert into public.idempotency_keys (actor_id, key, action, request_hash)
  values ('00000000-0000-4000-8000-000000000804', '00000000-0000-4000-8000-0000000e0745', 'center.create',
          encode(sha256(convert_to('e2e-t10-request-745', 'UTF8')), 'hex'));
select throws_ok(format('select private.idem_claim(%L::uuid, %L::uuid, %L::text, %L::text)',
                        pg_temp.fx('PA'), pg_temp.k(745), 'center.create', pg_temp.h(745)),
  null::char(5), 'idem_claim: claimed key has no stored response',
  '7b A-12(5): idem_claim on a claimed key whose response is null raises (no silent second write)');

-- 7b guards A-11: state-dependent codes are stored and replayed for that key (13) --------------------------
create temp table t10_7b_a0 as select count(*) as n from public.audit_events;
insert into pg_temp.t10_r values ('k720',
  pg_temp.call(pg_temp.sql_set('PA', 720, 720, pg_temp.fx('Y'), false, 'E2E closing for test')));
select is((select r from pg_temp.t10_r where label = 'k720'),
  '{"ok": false, "code": "no_change"}'::jsonb, '7b A-11: deactivate inactive Y with key 720 → no_change');
select is((select jsonb_build_object('n', count(*), 'response', min(response::text)::jsonb) from public.idempotency_keys
            where actor_id = pg_temp.fx('PA') and key = pg_temp.k(720)),
  '{"n": 1, "response": {"ok": false, "code": "no_change"}}'::jsonb,
  '7b A-11: no_change is stored as the response of key 720 (1 idempotency row)');
select is(pg_temp.call(pg_temp.sql_set('PA', 721, 721, pg_temp.fx('Y'), true, 'E2E reopening for test')),
  jsonb_build_object('ok', true, 'centerId', pg_temp.fx('Y'), 'isActive', true),
  '7b A-11: reactivate Y with key 721 → ok');
select is(pg_temp.call(pg_temp.sql_set('PA', 720, 720, pg_temp.fx('Y'), false, 'E2E closing for test')),
  '{"ok": false, "code": "no_change"}'::jsonb,
  '7b A-11: replay key 720 + same hash after Y changed → the stored no_change (the response to a request is fixed)');
select is((select jsonb_build_object(
             'y_active', (select is_active from public.centers where id = pg_temp.fx('Y')),
             'audit_delta', (select count(*) from public.audit_events) - (select n from pg_temp.t10_7b_a0),
             'y_audit', (select count(*) from public.audit_events where object_id = pg_temp.fx('Y')))),
  '{"y_active": true, "audit_delta": 1, "y_audit": 1}'::jsonb,
  '7b A-11: the replay did not deactivate Y; audit delta 1 (the key-721 reactivation only)');
select * from pg_temp.expect('7b A-11: key 720 + other hash',
  pg_temp.sql_set('PA', 720, 746, pg_temp.fx('Y'), false, 'E2E closing for test'), 'idempotency_conflict', true);
select is(pg_temp.call(pg_temp.sql_set('PA', 722, 722, '00000000-0000-4000-8000-0000000cbeef', false, 'E2E closing unknown')),
  '{"ok": false, "code": "not_found"}'::jsonb, '7b A-11: unknown center uuid with key 722 → not_found');
select is(pg_temp.call(pg_temp.sql_set('PA', 722, 722, '00000000-0000-4000-8000-0000000cbeef', false, 'E2E closing unknown')),
  '{"ok": false, "code": "not_found"}'::jsonb, '7b A-11: replay key 722 → not_found');
select is((select jsonb_build_object(
             'audit', (select count(*) from public.audit_events where request_id = pg_temp.k(722)),
             'idem', (select count(*) from public.idempotency_keys where actor_id = pg_temp.fx('PA') and key = pg_temp.k(722)),
             'response', (select response from public.idempotency_keys where actor_id = pg_temp.fx('PA') and key = pg_temp.k(722)))),
  '{"audit": 0, "idem": 1, "response": {"ok": false, "code": "not_found"}}'::jsonb,
  '7b A-11: key 722 wrote 0 audit rows and 1 idempotency row holding not_found');
select is(pg_temp.call(pg_temp.sql_create('PA', 723, 723, 'E2E Tmp 1723', 'e2e-iso-a', null, 'Asia/Kolkata')),
  '{"ok": false, "code": "slug_taken"}'::jsonb, '7b A-11: create with slug of A and key 723 → slug_taken');
select is(pg_temp.call(pg_temp.sql_create('PA', 723, 723, 'E2E Tmp 1723', 'e2e-iso-a', null, 'Asia/Kolkata')),
  '{"ok": false, "code": "slug_taken"}'::jsonb, '7b A-11: replay key 723 → slug_taken');
select is((select jsonb_build_object('n', count(*), 'response', min(response::text)::jsonb,
                                     'audit', (select count(*) from public.audit_events where request_id = pg_temp.k(723)))
             from public.idempotency_keys where actor_id = pg_temp.fx('PA') and key = pg_temp.k(723)),
  '{"n": 1, "response": {"ok": false, "code": "slug_taken"}, "audit": 0}'::jsonb,
  '7b A-11: key 723 → 1 idempotency row holding slug_taken, 0 audit rows');

-- ====================================================================================================== 8 ===
-- Step 8 (M3 part 2): public.admin_check_assign, public.admin_create_or_attach, public.admin_remove_role.
-- AC-6..AC-10, AC-12, AC-16, AC-20 (SQL side). A-11: target locks come after the claim, so already_assigned,
-- not_found (assignment), already_removed, cannot_remove_self and target-based forbidden may leave an idempotency
-- row; those cases assert "no profiles, pins, assignments or audit rows" only. Codes that depend only on inputs
-- and the actor (gate, invalid_*, null id / role → invalid_request, reason_required, actor-based forbidden,
-- center not_found / center_inactive) are decided before the claim and write nothing at all (A-12, spec M3).
-- A-15: a center admin acts only at centers where they hold center_admin: CA at A on active B → forbidden;
-- CA* (admin only of inactive C) on C → forbidden.
-- Signatures (spec M3; every admin_* starts with p_actor uuid, p_request_id uuid, p_request_hash text):
--   admin_check_assign(p_actor uuid, p_center_id uuid, p_role public.staff_role) returns text  ('ok' or a code)
--   admin_create_or_attach(p_actor, p_request_id, p_request_hash, p_center_id uuid, p_role public.staff_role,
--       p_phone_e164 text, p_display_name text, p_new_user_id uuid, p_temp_pin_hash text) returns jsonb
--   admin_remove_role(p_actor, p_request_id, p_request_hash, p_assignment_id uuid, p_reason text) returns jsonb
-- p_new_user_id stands for the GoTrue user console-admin creates first, so this file pre-creates auth.users rows
-- (no profile) for every new-phone call. Keys 8xx / 9xx. Test numbers +91 90000 011xx (personas), 012xx (new).
create temp table t8_audit0 as select count(*) as n from public.audit_events;

-- personas: E1 member (no role, existing account), CA2 center_admin@A, S2 / S3 / S4 staff@A, SC staff@C,
-- E2 staff@B, R2 revoked staff@A; PA2 (above) also gets center_admin@B
insert into auth.users (id, instance_id, aud, role, email, phone)
select ('00000000-0000-4000-8000-0000000011' || n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated',
       'authenticated', 'u-11' || n || '@users.wellnesspass.invalid', '9190000011' || n
  from unnest(array['21', '22', '23', '24', '25', '26', '27', '28']) n;
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000001121', 'E2E Tmp Existing 1121', '+919000001121'),
  ('00000000-0000-4000-8000-000000001122', 'E2E Tmp Admin A2 1122', '+919000001122'),
  ('00000000-0000-4000-8000-000000001123', 'E2E Tmp Staff A2 1123', '+919000001123'),
  ('00000000-0000-4000-8000-000000001124', 'E2E Tmp Staff A3 1124', '+919000001124'),
  ('00000000-0000-4000-8000-000000001125', 'E2E Tmp Staff A4 1125', '+919000001125'),
  ('00000000-0000-4000-8000-000000001126', 'E2E Tmp Staff C 1126',  '+919000001126'),
  ('00000000-0000-4000-8000-000000001127', 'E2E Tmp Staff B2 1127', '+919000001127'),
  ('00000000-0000-4000-8000-000000001128', 'E2E Tmp Removed 1128',  '+919000001128');
insert into public.auth_pins (user_id, pin_hash, must_change_pin, failed_attempts)
select ('00000000-0000-4000-8000-0000000011' || n)::uuid, 'e2e-t10-hash-11' || n, false,
       case when n = '21' then 2 else 0 end
  from unnest(array['21', '22', '23', '24', '25', '26', '27', '28']) n;
insert into public.role_assignments (id, user_id, role, center_id, created_by, revoked_at, revoked_by) values
  ('00000000-0000-4000-8000-00000000b122', '00000000-0000-4000-8000-000000001122', 'center_admin', '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000804', null, null),
  ('00000000-0000-4000-8000-00000000b123', '00000000-0000-4000-8000-000000001123', 'staff',        '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000803', null, null),
  ('00000000-0000-4000-8000-00000000b124', '00000000-0000-4000-8000-000000001124', 'staff',        '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000803', null, null),
  ('00000000-0000-4000-8000-00000000b125', '00000000-0000-4000-8000-000000001002', 'center_admin', '00000000-0000-4000-8000-0000000c0802', '00000000-0000-4000-8000-000000000804', null, null),
  ('00000000-0000-4000-8000-00000000b126', '00000000-0000-4000-8000-000000001125', 'staff',        '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000803', null, null),
  ('00000000-0000-4000-8000-00000000b127', '00000000-0000-4000-8000-000000001126', 'staff',        '00000000-0000-4000-8000-0000000c0803', '00000000-0000-4000-8000-000000000804', null, null),
  ('00000000-0000-4000-8000-00000000b128', '00000000-0000-4000-8000-000000001127', 'staff',        '00000000-0000-4000-8000-0000000c0802', '00000000-0000-4000-8000-000000000804', null, null),
  ('00000000-0000-4000-8000-00000000b129', '00000000-0000-4000-8000-000000001128', 'staff',        '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000803', now(), '00000000-0000-4000-8000-000000000803');
insert into pg_temp.iso_fx (label, id) values
  ('E1',  '00000000-0000-4000-8000-000000001121'), ('CA2', '00000000-0000-4000-8000-000000001122'),
  ('S2',  '00000000-0000-4000-8000-000000001123'), ('S3',  '00000000-0000-4000-8000-000000001124'),
  ('S4',  '00000000-0000-4000-8000-000000001125'), ('SC',  '00000000-0000-4000-8000-000000001126'),
  ('E2',  '00000000-0000-4000-8000-000000001127'), ('R2',  '00000000-0000-4000-8000-000000001128'),
  ('ra:PP',     '00000000-0000-4000-8000-00000000b001'), ('ra:PA2',    '00000000-0000-4000-8000-00000000b002'),
  ('ra:CA2@A',  '00000000-0000-4000-8000-00000000b122'), ('ra:S2@A',   '00000000-0000-4000-8000-00000000b123'),
  ('ra:S3@A',   '00000000-0000-4000-8000-00000000b124'), ('ra:PA2@B',  '00000000-0000-4000-8000-00000000b125'),
  ('ra:S4@A',   '00000000-0000-4000-8000-00000000b126'), ('ra:SC@C',   '00000000-0000-4000-8000-00000000b127'),
  ('ra:E2@B',   '00000000-0000-4000-8000-00000000b128'), ('ra:R2@A',   '00000000-0000-4000-8000-00000000b129');

-- step-8 helpers ------------------------------------------------------------------------------------------
-- new account n → pre-created GoTrue user id, phone +91 90000 012nn
create function pg_temp.u8(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000012' || lpad(p_n::text, 2, '0'))::uuid $$;
create function pg_temp.ph8(p_n int) returns text language sql immutable as $$
  select '+9190000012' || lpad(p_n::text, 2, '0') $$;
-- bcrypt-shaped test value for the spec regex ^\$2[aby]\$[0-9]{2}\$.{53}$ (not a hash of any PIN)
create function pg_temp.bh(p_cost text) returns text language sql immutable as $$
  select '$2b$' || p_cost || '$' || rpad('E2EtestOnlyNotARealBcryptHash', 53, 'x') $$;
-- center label → uuid; 'NULL' → null, 'UNKNOWN' → an id no center has
create function pg_temp.c8(p_label text) returns uuid language sql stable as $$
  select case p_label when 'NULL' then null::uuid when 'UNKNOWN' then '00000000-0000-4000-8000-0000000cdead'::uuid
                      else pg_temp.fx(p_label) end $$;
create function pg_temp.e8(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code) $$;

insert into auth.users (id, instance_id, aud, role, email, phone)
select pg_temp.u8(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'u-' || (1200 + n) || '@users.wellnesspass.invalid', ltrim(pg_temp.ph8(n), '+')
  from generate_series(1, 80) n;

create function pg_temp.sql_check(p_actor text, p_center uuid, p_role text) returns text language sql as $$
  select format('select to_jsonb(public.admin_check_assign(%L::uuid, %L::uuid, %L::public.staff_role))',
                pg_temp.fx(p_actor), p_center, p_role) $$;
create function pg_temp.sql_coa_raw(p_actor uuid, p_key uuid, p_hash text, p_center uuid, p_role text, p_phone text,
                                    p_name text, p_new uuid, p_pin_hash text) returns text language sql as $$
  select format('select public.admin_create_or_attach(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.staff_role, '
                '%L::text, %L::text, %L::uuid, %L::text)',
                p_actor, p_key, p_hash, p_center, p_role, p_phone, p_name, p_new, p_pin_hash) $$;
create function pg_temp.sql_coa(p_actor text, p_key int, p_hash int, p_center uuid, p_role text, p_phone text,
                                p_name text, p_new uuid, p_pin_hash text) returns text language sql as $$
  select pg_temp.sql_coa_raw(pg_temp.fx(p_actor), pg_temp.k(p_key), pg_temp.h(p_hash), p_center, p_role, p_phone,
                             p_name, p_new, p_pin_hash) $$;
create function pg_temp.sql_rm_raw(p_actor uuid, p_key uuid, p_hash text, p_assignment uuid, p_reason text)
returns text language sql as $$
  select format('select public.admin_remove_role(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                p_actor, p_key, p_hash, p_assignment, p_reason) $$;
create function pg_temp.sql_rm(p_actor text, p_key int, p_hash int, p_assignment uuid, p_reason text)
returns text language sql as $$
  select pg_temp.sql_rm_raw(pg_temp.fx(p_actor), pg_temp.k(p_key), pg_temp.h(p_hash), p_assignment, p_reason) $$;

-- fingerprint of everything an account / role function may write (idempotency_keys optional)
create function pg_temp.state8(p_idem boolean) returns text language sql as $$
  select concat_ws(' | ',
    'profiles ' || (select count(*) || ' ' || md5(coalesce(string_agg(p::text, ',' order by p.id), '')) from public.profiles p),
    'pins ' || (select count(*) || ' ' || md5(coalesce(string_agg(a::text, ',' order by a.user_id), '')) from public.auth_pins a),
    'assignments ' || (select count(*) || ' ' || md5(coalesce(string_agg(r::text, ',' order by r.id), ''))
                         from public.role_assignments r),
    'audit ' || (select count(*) from public.audit_events),
    case when p_idem then 'idem ' || (select count(*) from public.idempotency_keys) end) $$;
create function pg_temp.counts8() returns jsonb language sql as $$
  select jsonb_build_object('profiles', (select count(*) from public.profiles), 'pins', (select count(*) from public.auth_pins),
                            'assignments', (select count(*) from public.role_assignments),
                            'audit', (select count(*) from public.audit_events),
                            'idem', (select count(*) from public.idempotency_keys)) $$;
create function pg_temp.delta8(p_a jsonb, p_b jsonb) returns jsonb language sql immutable as $$
  select jsonb_object_agg(k, (p_b ->> k)::bigint - (p_a ->> k)::bigint) from jsonb_object_keys(p_a) k $$;

-- 2 TAP lines: exact body, then "nothing written" (p_idem: also no idempotency row, i.e. decided before the claim)
create function pg_temp.expect8(p_desc text, p_sql text, p_body jsonb, p_idem boolean) returns setof text
language plpgsql as $$
declare s0 text; r jsonb;
begin
  s0 := pg_temp.state8(p_idem);
  r := pg_temp.call(p_sql);
  return next is(r, p_body, p_desc || ' → ' || coalesce(p_body ->> 'code', p_body::text));
  return next is(pg_temp.state8(p_idem), s0, p_desc || ': writes nothing'
    || case when p_idem then ' (no profiles, pins, assignments, audit or idempotency rows)'
            else ' (no profiles, pins, assignments or audit rows)' end);
end $$;

create temp table t8_fns (sig text primary key);
insert into pg_temp.t8_fns (sig) values
  ('public.admin_check_assign(uuid, uuid, public.staff_role)'),
  ('public.admin_create_or_attach(uuid, uuid, text, uuid, public.staff_role, text, text, uuid, text)'),
  ('public.admin_remove_role(uuid, uuid, text, uuid, text)');

-- AC-8 matrix: actor × role × center. Each row runs admin_check_assign, then admin_create_or_attach for a new
-- phone; both must give `expected` ('ok' = success). All error codes here are decided before the claim.
create temp table t8_matrix (n int primary key, actor text, role text, center text, expected text);
insert into pg_temp.t8_matrix (n, actor, role, center, expected) values
  ( 1, 'PA',  'staff',          'A',       'ok'),
  ( 2, 'PA',  'center_admin',   'A',       'ok'),
  ( 3, 'PA',  'staff',          'B',       'ok'),
  ( 4, 'PA',  'center_admin',   'B',       'ok'),
  ( 5, 'PA',  'staff',          'C',       'center_inactive'),
  ( 6, 'PA',  'center_admin',   'C',       'center_inactive'),
  ( 7, 'PA',  'staff',          'UNKNOWN', 'not_found'),
  ( 8, 'PA',  'platform_admin', 'A',       'invalid_role'),
  ( 9, 'CA',  'staff',          'A',       'ok'),
  (10, 'CA',  'center_admin',   'A',       'forbidden'),
  (11, 'CA',  'staff',          'B',       'forbidden'),
  (12, 'CA',  'center_admin',   'B',       'forbidden'),
  (13, 'CA',  'staff',          'C',       'forbidden'),
  (14, 'CA',  'staff',          'UNKNOWN', 'forbidden'),
  (15, 'CA*', 'staff',          'C',       'forbidden'),
  (16, 'CA*', 'staff',          'A',       'forbidden'),
  (17, 'S',   'staff',          'A',       'forbidden'),
  (18, 'M',   'staff',          'A',       'forbidden'),
  (19, 'SB',  'staff',          'B',       'forbidden'),
  (20, 'R',   'staff',          'A',       'forbidden'),
  (21, 'T',   'staff',          'A',       'pin_change_required'),
  (22, 'PP',  'staff',          'A',       'pin_change_required'),
  (23, 'M',   'platform_admin', 'A',       'forbidden'),
  (24, 'PA',  'staff',          'NULL',    'invalid_request'),
  (25, 'PA',  'NULL',           'A',       'invalid_request');

create function pg_temp.run_check_matrix() returns setof text language plpgsql as $$
declare m record; r jsonb;
begin
  for m in select * from pg_temp.t8_matrix order by n loop
    r := pg_temp.call(pg_temp.sql_check(m.actor, pg_temp.c8(m.center), nullif(m.role, 'NULL')));
    return next is(r #>> '{}', m.expected,
      format('AC-8 admin_check_assign #%s: %s assigns %s at %s → %s', m.n, m.actor, m.role, m.center, m.expected));
  end loop;
end $$;

create function pg_temp.run_assign_matrix() returns setof text language plpgsql as $$
declare m record; r jsonb; c0 jsonb; s0 text; v_desc text;
begin
  for m in select * from pg_temp.t8_matrix order by n loop
    v_desc := format('AC-8 create_or_attach #%s: %s assigns %s at %s (new phone)', m.n, m.actor, m.role, m.center);
    c0 := pg_temp.counts8();
    s0 := pg_temp.state8(true);
    r := pg_temp.call(pg_temp.sql_coa(m.actor, 800 + m.n, 800 + m.n, pg_temp.c8(m.center), nullif(m.role, 'NULL'),
                                      pg_temp.ph8(m.n), 'E2E Tmp ' || (1200 + m.n), pg_temp.u8(m.n), pg_temp.bh('08')));
    insert into pg_temp.t10_r (label, r) values ('m' || m.n, r);
    if m.expected = 'ok' then
      return next is(r - 'assignmentId', jsonb_build_object('ok', true, 'userId', pg_temp.u8(m.n), 'existingAccount', false),
                     v_desc || ' → {ok:true, userId = p_new_user_id, assignmentId, existingAccount:false}');
      return next is(pg_temp.delta8(c0, pg_temp.counts8()),
                     '{"profiles": 1, "pins": 1, "assignments": 1, "audit": 1, "idem": 1}'::jsonb,
                     v_desc || ': writes 1 profile, 1 auth_pins row, 1 assignment, 1 audit row, 1 idempotency row');
    else
      return next is(r, pg_temp.e8(m.expected), v_desc || ' → ' || m.expected);
      return next is(pg_temp.state8(true), s0,
                     v_desc || ': writes nothing (no profiles, pins, assignments, audit or idempotency rows)');
    end if;
  end loop;
end $$;

-- catalog: signatures, attributes, EXECUTE (7) ------------------------------------------------------------
select is(pg_temp.returns_of('public.admin_check_assign(uuid, uuid, public.staff_role)'), 'text',
  'public.admin_check_assign(p_actor uuid, p_center_id uuid, p_role staff_role) returns text');
select is(pg_temp.returns_of('public.admin_create_or_attach(uuid, uuid, text, uuid, public.staff_role, text, text, uuid, text)'), 'jsonb',
  'public.admin_create_or_attach(p_actor, p_request_id, p_request_hash, p_center_id, p_role, p_phone_e164, p_display_name, p_new_user_id, p_temp_pin_hash) returns jsonb');
select is(pg_temp.returns_of('public.admin_remove_role(uuid, uuid, text, uuid, text)'), 'jsonb',
  'public.admin_remove_role(p_actor, p_request_id, p_request_hash, p_assignment_id, p_reason) returns jsonb');
select is_empty($$
  select f.sig from pg_temp.t8_fns f left join pg_proc p on p.oid = to_regprocedure(f.sig)
   where p.oid is null
      or not (p.prosecdef and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
              and coalesce(p.proconfig @> array['search_path=""'], false))
$$, 'M3 step-8 functions exist and are plpgsql, SECURITY DEFINER, search_path '''' (missing or wrong listed)');
select is_empty($$
  select f.sig from pg_temp.t8_fns f
   where to_regprocedure(f.sig) is null
      or not has_function_privilege('service_role', to_regprocedure(f.sig), 'EXECUTE')
      or has_function_privilege('anon', to_regprocedure(f.sig), 'EXECUTE')
      or has_function_privilege('authenticated', to_regprocedure(f.sig), 'EXECUTE')
      or pg_temp.public_execute(to_regprocedure(f.sig))
$$, 'M3 step-8 functions: EXECUTE for service_role only (not public, anon, authenticated)');
set local role anon;
select throws_ok($$ select public.admin_check_assign(gen_random_uuid(), gen_random_uuid(), 'staff'::public.staff_role) $$,
  '42501', null, 'anon EXECUTE admin_check_assign → 42501');
reset role;
select pg_temp."as"('PA');
select throws_ok($$ select public.admin_remove_role(gen_random_uuid(), gen_random_uuid(), repeat('a', 64),
                    gen_random_uuid(), 'E2E reason') $$,
  '42501', null, 'authenticated (even a platform admin) EXECUTE admin_remove_role → 42501');
reset role;

-- AC-8 admin_check_assign matrix, read-only (26) ----------------------------------------------------------
create temp table t8_s0 as select pg_temp.state8(true) as s;
select * from pg_temp.run_check_matrix();
select is(pg_temp.state8(true), (select s from pg_temp.t8_s0),
  'admin_check_assign is read-only: 25 calls wrote no profiles, pins, assignments, audit or idempotency rows');

-- AC-6 / AC-8 admin_create_or_attach matrix, same codes as admin_check_assign (50) -------------------------
select * from pg_temp.run_assign_matrix();

-- AC-6 new account in detail: row 9 (CA → staff at own active A), row 2 (PA → center_admin) (13) -----------
select is((select jsonb_build_object('display_name', display_name, 'phone_e164', phone_e164)
             from public.profiles where id = pg_temp.u8(9)),
  jsonb_build_object('display_name', 'E2E Tmp 1209', 'phone_e164', pg_temp.ph8(9)),
  'AC-6: new account → profiles row (id = p_new_user_id) with the given name and phone');
select is((select jsonb_build_object('pin_hash', pin_hash, 'must_change_pin', must_change_pin,
                                     'failed_attempts', failed_attempts, 'locked_until', locked_until)
             from public.auth_pins where user_id = pg_temp.u8(9)),
  jsonb_build_object('pin_hash', pg_temp.bh('08'), 'must_change_pin', true, 'failed_attempts', 0, 'locked_until', null),
  'AC-6: new account → auth_pins with the temporary hash as passed (cost 08 accepted), must_change_pin=true, counters clear');
select is((select jsonb_build_object('id', id, 'role', role, 'center_id', center_id, 'created_by', created_by,
                                     'revoked_at', revoked_at, 'revoked_by', revoked_by)
             from public.role_assignments where user_id = pg_temp.u8(9)),
  jsonb_build_object('id', (select r ->> 'assignmentId' from pg_temp.t10_r where label = 'm9'), 'role', 'staff',
                     'center_id', pg_temp.fx('A'), 'created_by', pg_temp.fx('CA'), 'revoked_at', null, 'revoked_by', null),
  'AC-6: exactly one active staff assignment at A, created_by = actor, id = response assignmentId');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a
            where a.actor_id = pg_temp.fx('CA') and a.request_id = pg_temp.k(809)),
  jsonb_build_object('actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin', 'action', 'account.created',
    'object_type', 'account', 'object_id', pg_temp.u8(9), 'center_id', pg_temp.fx('A'), 'reason', null, 'before', null,
    'after', jsonb_build_object('user_id', pg_temp.u8(9), 'role', 'staff', 'center_id', pg_temp.fx('A'), 'must_change_pin', true),
    'request_id', pg_temp.k(809)),
  'AC-6: 1 account.created row: center_admin, account/user id, center A, after = {user_id, role, center_id, must_change_pin:true} only');
select ok((select coalesce(a.after::text, '') || coalesce(a.before::text, '') from public.audit_events a
            where a.actor_id = pg_temp.fx('CA') and a.request_id = pg_temp.k(809))
          !~ '9000001209|E2E Tmp 1209|\$2[aby]\$|E2EtestOnly',
  'AC-6 / AC-33: the account.created row holds no PIN hash, phone or name');
select is((select jsonb_build_object('hash', request_hash, 'response', response) from public.idempotency_keys
            where actor_id = pg_temp.fx('CA') and key = pg_temp.k(809)),
  jsonb_build_object('hash', pg_temp.h(809), 'response', (select r from pg_temp.t10_r where label = 'm9')),
  'AC-12: the create_or_attach response is stored under (actor, key) with the request hash');
select * from pg_temp.expect8('AC-12: create_or_attach replay, same key 809 + same hash',
  pg_temp.sql_coa('CA', 809, 809, pg_temp.fx('A'), 'staff', pg_temp.ph8(9), 'E2E Tmp 1209', pg_temp.u8(9), pg_temp.bh('08')),
  (select r from pg_temp.t10_r where label = 'm9'), true);
select * from pg_temp.expect8('AC-12: create_or_attach, same key 809 + different hash',
  pg_temp.sql_coa('CA', 809, 899, pg_temp.fx('A'), 'staff', pg_temp.ph8(59), 'E2E Tmp 1259', pg_temp.u8(59), pg_temp.bh('08')),
  pg_temp.e8('idempotency_conflict'), true);
select is((select jsonb_build_object('actor_role', actor_role, 'action', action, 'object_id', object_id, 'after', after)
             from public.audit_events where actor_id = pg_temp.fx('PA') and request_id = pg_temp.k(802)),
  jsonb_build_object('actor_role', 'platform_admin', 'action', 'account.created', 'object_id', pg_temp.u8(2),
    'after', jsonb_build_object('user_id', pg_temp.u8(2), 'role', 'center_admin', 'center_id', pg_temp.fx('A'), 'must_change_pin', true)),
  'AC-6 / AC-8: platform admin → center_admin at A: account.created with actor_role platform_admin, role center_admin');
select pg_temp."as"('CA');
select is((select count(*)::int from public.profiles where id = pg_temp.u8(9)), 1,
  'AC-6 / AC-22: the center admin reads the new staff profile through RLS');
select is((select must_change_pin from public.auth_pins where user_id = pg_temp.u8(9)), true,
  'AC-6 / AC-35: the center admin sees must_change_pin=true for the new staff ("! Must set PIN")');
reset role;

-- AC-7 existing phone: attach, PIN / name / must_change_pin unchanged, p_new_user_id ignored (12) ---------
create temp table t8_c850 as select pg_temp.counts8() as c;
insert into pg_temp.t10_r values ('e1',
  pg_temp.call(pg_temp.sql_coa('CA', 850, 850, pg_temp.fx('A'), 'staff', '+919000001121', 'E2E Tmp Other 1250',
                               pg_temp.u8(50), pg_temp.bh('08'))));
select is((select r - 'assignmentId' from pg_temp.t10_r where label = 'e1'),
  jsonb_build_object('ok', true, 'userId', pg_temp.fx('E1'), 'existingAccount', true),
  'AC-7: existing phone → {ok:true, userId = the existing account, assignmentId, existingAccount:true}');
select is((select jsonb_build_object('id', id, 'role', role, 'created_by', created_by) from public.role_assignments
            where user_id = pg_temp.fx('E1') and center_id = pg_temp.fx('A') and revoked_at is null),
  jsonb_build_object('id', (select r ->> 'assignmentId' from pg_temp.t10_r where label = 'e1'), 'role', 'staff',
                     'created_by', pg_temp.fx('CA')),
  'AC-7: the role is attached to the existing account (staff at A, created_by = actor)');
select is((select jsonb_build_object('display_name', display_name, 'phone_e164', phone_e164) from public.profiles
            where id = pg_temp.fx('E1')),
  '{"display_name": "E2E Tmp Existing 1121", "phone_e164": "+919000001121"}'::jsonb,
  'AC-7: display_name unchanged (the passed name is ignored)');
select is((select jsonb_build_object('pin_hash', pin_hash, 'must_change_pin', must_change_pin, 'failed_attempts', failed_attempts)
             from public.auth_pins where user_id = pg_temp.fx('E1')),
  '{"pin_hash": "e2e-t10-hash-1121", "must_change_pin": false, "failed_attempts": 2}'::jsonb,
  'AC-7: pin_hash, must_change_pin and counters unchanged (the temporary hash is ignored)');
select is((select jsonb_build_object('profiles', (select count(*) from public.profiles where id = pg_temp.u8(50)),
                                     'pins', (select count(*) from public.auth_pins where user_id = pg_temp.u8(50)),
                                     'assignments', (select count(*) from public.role_assignments where user_id = pg_temp.u8(50)))),
  '{"profiles": 0, "pins": 0, "assignments": 0}'::jsonb, 'AC-7: p_new_user_id is ignored (no rows for it)');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a
            where a.actor_id = pg_temp.fx('CA') and a.request_id = pg_temp.k(850)),
  jsonb_build_object('actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin', 'action', 'role.assigned',
    'object_type', 'role_assignment', 'object_id', (select r ->> 'assignmentId' from pg_temp.t10_r where label = 'e1'),
    'center_id', pg_temp.fx('A'), 'reason', null, 'before', null,
    'after', jsonb_build_object('user_id', pg_temp.fx('E1'), 'role', 'staff', 'center_id', pg_temp.fx('A'), 'existing_account', true),
    'request_id', pg_temp.k(850)),
  'AC-7: 1 role.assigned row: role_assignment/id, center A, after = {user_id, role, center_id, existing_account:true} only');
select is(pg_temp.delta8((select c from pg_temp.t8_c850), pg_temp.counts8()),
  '{"profiles": 0, "pins": 0, "assignments": 1, "audit": 1, "idem": 1}'::jsonb,
  'AC-7: attach writes 1 assignment, 1 audit row, 1 idempotency row and no profile or pin row');
insert into pg_temp.t10_r values ('e2',
  pg_temp.call(pg_temp.sql_coa('PA', 851, 851, pg_temp.fx('A'), 'center_admin', '+919000001127', 'E2E Tmp 1251',
                               pg_temp.u8(51), pg_temp.bh('08'))));
select is((select r - 'assignmentId' from pg_temp.t10_r where label = 'e2'),
  jsonb_build_object('ok', true, 'userId', pg_temp.fx('E2'), 'existingAccount', true),
  'AC-7 / AC-8: platform admin attaches center_admin at A to staff of B → existingAccount:true');
select is((select array_agg(ra.role::text || '@' || f.label order by f.label) from public.role_assignments ra
             join pg_temp.iso_fx f on f.id = ra.center_id
            where ra.user_id = pg_temp.fx('E2') and ra.revoked_at is null),
  array['center_admin@A', 'staff@B'], 'AC-7: a role at another center does not block; both active roles kept');
select is((select jsonb_build_object('actor_role', actor_role, 'action', action, 'after', after) from public.audit_events
            where actor_id = pg_temp.fx('PA') and request_id = pg_temp.k(851)),
  jsonb_build_object('actor_role', 'platform_admin', 'action', 'role.assigned',
    'after', jsonb_build_object('user_id', pg_temp.fx('E2'), 'role', 'center_admin', 'center_id', pg_temp.fx('A'), 'existing_account', true)),
  'AC-7: role.assigned row for the platform admin attach (actor_role platform_admin, role center_admin)');
insert into pg_temp.t10_r values ('r2',
  pg_temp.call(pg_temp.sql_coa('CA', 852, 852, pg_temp.fx('A'), 'staff', '+919000001128', 'E2E Tmp 1252',
                               pg_temp.u8(52), pg_temp.bh('08'))));
select is((select r - 'assignmentId' from pg_temp.t10_r where label = 'r2'),
  jsonb_build_object('ok', true, 'userId', pg_temp.fx('R2'), 'existingAccount', true),
  'AC-7 / AC-9: a removed staff member can be attached again at the same center');
select is((select jsonb_build_object('rows', count(*), 'active', count(*) filter (where revoked_at is null),
                                     'old_still_revoked', bool_or(id = pg_temp.fx('ra:R2@A') and revoked_at is not null))
             from public.role_assignments where user_id = pg_temp.fx('R2') and center_id = pg_temp.fx('A')),
  '{"rows": 2, "active": 1, "old_still_revoked": true}'::jsonb,
  'AC-7 / AC-10: re-attach adds a new row; the revoked row is kept and stays revoked');

-- AC-9 one active role per person per center: already_assigned + currentRole (10) -------------------------
select * from pg_temp.expect8('AC-9: platform admin assigns center_admin at A to S (staff at A)',
  pg_temp.sql_coa('PA', 855, 855, pg_temp.fx('A'), 'center_admin', '+919000000802', 'E2E Tmp 1255', pg_temp.u8(55), pg_temp.bh('08')),
  '{"ok": false, "code": "already_assigned", "currentRole": "staff"}'::jsonb, false);
select * from pg_temp.expect8('AC-9: center admin assigns staff at A to S (same role)',
  pg_temp.sql_coa('CA', 856, 856, pg_temp.fx('A'), 'staff', '+919000000802', 'E2E Tmp 1256', pg_temp.u8(56), pg_temp.bh('08')),
  '{"ok": false, "code": "already_assigned", "currentRole": "staff"}'::jsonb, false);
select * from pg_temp.expect8('AC-9: platform admin assigns staff at A to CA (center_admin at A)',
  pg_temp.sql_coa('PA', 857, 857, pg_temp.fx('A'), 'staff', '+919000000803', 'E2E Tmp 1257', pg_temp.u8(57), pg_temp.bh('08')),
  '{"ok": false, "code": "already_assigned", "currentRole": "center_admin"}'::jsonb, false);
select * from pg_temp.expect8('AC-9: center admin assigns staff at A to E2 (center_admin at A since the attach above)',
  pg_temp.sql_coa('CA', 858, 858, pg_temp.fx('A'), 'staff', '+919000001127', 'E2E Tmp 1258', pg_temp.u8(58), pg_temp.bh('08')),
  '{"ok": false, "code": "already_assigned", "currentRole": "center_admin"}'::jsonb, false);
select is((select response from public.idempotency_keys where actor_id = pg_temp.fx('PA') and key = pg_temp.k(855)),
  '{"ok": false, "code": "already_assigned", "currentRole": "staff"}'::jsonb,
  'A-11: already_assigned (decided under the phone lock, after the claim) is stored as the key''s response');
select is(pg_temp.call(pg_temp.sql_coa('PA', 855, 855, pg_temp.fx('A'), 'center_admin', '+919000000802', 'E2E Tmp 1255',
                                       pg_temp.u8(55), pg_temp.bh('08'))),
  '{"ok": false, "code": "already_assigned", "currentRole": "staff"}'::jsonb, 'A-11: replay key 855 → already_assigned again');

-- new-phone requirements: hash regex (any 2-digit cost), new user id, name → invalid_request (15) ----------
select * from pg_temp.expect8('new phone with temp hash "x"',
  pg_temp.sql_coa('PA', 860, 860, pg_temp.fx('B'), 'staff', pg_temp.ph8(60), 'E2E Tmp 1260', pg_temp.u8(60), 'x'),
  pg_temp.e8('invalid_request'), false);
select * from pg_temp.expect8('new phone with a 1-digit bcrypt cost ("$2b$8$…")',
  pg_temp.sql_coa('PA', 861, 861, pg_temp.fx('B'), 'staff', pg_temp.ph8(61), 'E2E Tmp 1261', pg_temp.u8(61),
                  '$2b$8$' || rpad('E2EtestOnlyNotARealBcryptHash', 53, 'x')),
  pg_temp.e8('invalid_request'), false);
select * from pg_temp.expect8('new phone with a null temp hash',
  pg_temp.sql_coa('PA', 862, 862, pg_temp.fx('B'), 'staff', pg_temp.ph8(62), 'E2E Tmp 1262', pg_temp.u8(62), null),
  pg_temp.e8('invalid_request'), false);
select * from pg_temp.expect8('new phone with a null p_new_user_id',
  pg_temp.sql_coa('PA', 863, 863, pg_temp.fx('B'), 'staff', pg_temp.ph8(63), 'E2E Tmp 1263', null, pg_temp.bh('08')),
  pg_temp.e8('invalid_request'), false);
select * from pg_temp.expect8('new phone with a blank name "   "',
  pg_temp.sql_coa('PA', 864, 864, pg_temp.fx('B'), 'staff', pg_temp.ph8(64), '   ', pg_temp.u8(64), pg_temp.bh('08')),
  pg_temp.e8('invalid_name'), false);
select * from pg_temp.expect8('new phone with an 81-char name',
  pg_temp.sql_coa('PA', 865, 865, pg_temp.fx('B'), 'staff', pg_temp.ph8(65), 'E2E Tmp ' || repeat('n', 73), pg_temp.u8(65), pg_temp.bh('08')),
  pg_temp.e8('invalid_name'), false);
insert into pg_temp.t10_r values ('cost10',
  pg_temp.call(pg_temp.sql_coa('PA', 866, 866, pg_temp.fx('B'), 'staff', pg_temp.ph8(66), 'E2E Tmp 1266', pg_temp.u8(66), pg_temp.bh('10'))));
select is((select r - 'assignmentId' from pg_temp.t10_r where label = 'cost10'),
  jsonb_build_object('ok', true, 'userId', pg_temp.u8(66), 'existingAccount', false), 'new phone with cost 10 hash → ok');
select is((select pin_hash from public.auth_pins where user_id = pg_temp.u8(66)), pg_temp.bh('10'),
  'the cost-10 temporary hash is stored as passed');
select is((select pin_hash from public.auth_pins where user_id = pg_temp.u8(1)), pg_temp.bh('08'),
  'the cost-08 temporary hash (D-26 BCRYPT_COST) is stored as passed');

-- invalid_phone: input-only, before the claim (10) ---------------------------------------------------------
select * from pg_temp.expect8('phone null',
  pg_temp.sql_coa('PA', 870, 870, pg_temp.fx('B'), 'staff', null, 'E2E Tmp 1270', pg_temp.u8(70), pg_temp.bh('08')),
  pg_temp.e8('invalid_phone'), true);
select * from pg_temp.expect8('phone "9000001271" (not E.164)',
  pg_temp.sql_coa('PA', 871, 871, pg_temp.fx('B'), 'staff', '9000001271', 'E2E Tmp 1271', pg_temp.u8(71), pg_temp.bh('08')),
  pg_temp.e8('invalid_phone'), true);
select * from pg_temp.expect8('phone "+15551234567" (not +91)',
  pg_temp.sql_coa('PA', 872, 872, pg_temp.fx('B'), 'staff', '+15551234567', 'E2E Tmp 1272', pg_temp.u8(72), pg_temp.bh('08')),
  pg_temp.e8('invalid_phone'), true);
select * from pg_temp.expect8('phone "+91900000127" (9 digits)',
  pg_temp.sql_coa('PA', 873, 873, pg_temp.fx('B'), 'staff', '+91900000127', 'E2E Tmp 1273', pg_temp.u8(73), pg_temp.bh('08')),
  pg_temp.e8('invalid_phone'), true);
select * from pg_temp.expect8('phone "+915000001274" (not a mobile prefix)',
  pg_temp.sql_coa('PA', 874, 874, pg_temp.fx('B'), 'staff', '+915000001274', 'E2E Tmp 1274', pg_temp.u8(74), pg_temp.bh('08')),
  pg_temp.e8('invalid_phone'), true);

-- A-12 create_or_attach: null actor, malformed hash → invalid_request, not stored (4) ----------------------
select * from pg_temp.expect8('A-12: create_or_attach with null p_actor',
  pg_temp.sql_coa_raw(null, pg_temp.k(875), pg_temp.h(875), pg_temp.fx('B'), 'staff', pg_temp.ph8(75), 'E2E Tmp 1275',
                      pg_temp.u8(75), pg_temp.bh('08')),
  pg_temp.e8('invalid_request'), true);
select * from pg_temp.expect8('A-12: create_or_attach with an uppercase request hash',
  pg_temp.sql_coa_raw(pg_temp.fx('PA'), pg_temp.k(876), upper(pg_temp.h(876)), pg_temp.fx('B'), 'staff', pg_temp.ph8(76),
                      'E2E Tmp 1276', pg_temp.u8(76), pg_temp.bh('08')),
  pg_temp.e8('invalid_request'), true);

-- AC-10 remove: CA removes staff S2 at own A (7) -----------------------------------------------------------
create temp table t8_c900 as
  select pg_temp.counts8() as c,
         (select md5(string_agg(r::text, ',' order by r.id)) from public.role_assignments r
           where r.id <> '00000000-0000-4000-8000-00000000b123') as others,
         (select md5(string_agg(p::text, ',' order by p.id)) from public.profiles p) ||
         (select md5(string_agg(a::text, ',' order by a.user_id)) from public.auth_pins a) as people;
insert into pg_temp.t10_r values ('rm900',
  pg_temp.call(pg_temp.sql_rm('CA', 900, 900, pg_temp.fx('ra:S2@A'), 'E2E left the center')));
select is((select r from pg_temp.t10_r where label = 'rm900'),
  jsonb_build_object('ok', true, 'assignmentId', pg_temp.fx('ra:S2@A')), 'AC-10: CA removes staff at A → {ok:true, assignmentId}');
select is((select jsonb_build_object('revoked', revoked_at is not null, 'revoked_by', revoked_by, 'role', role)
             from public.role_assignments where id = pg_temp.fx('ra:S2@A')),
  jsonb_build_object('revoked', true, 'revoked_by', pg_temp.fx('CA'), 'role', 'staff'),
  'AC-10: the row is kept with revoked_at set and revoked_by = actor');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a
            where a.actor_id = pg_temp.fx('CA') and a.request_id = pg_temp.k(900)),
  jsonb_build_object('actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin', 'action', 'role.removed',
    'object_type', 'role_assignment', 'object_id', pg_temp.fx('ra:S2@A'), 'center_id', pg_temp.fx('A'),
    'reason', 'E2E left the center',
    'before', jsonb_build_object('user_id', pg_temp.fx('S2'), 'role', 'staff', 'center_id', pg_temp.fx('A'), 'revoked', false),
    'after', '{"revoked": true}'::jsonb, 'request_id', pg_temp.k(900)),
  'AC-10: 1 role.removed row: role_assignment/id, center A, reason, before {user_id,role,center_id,revoked:false}, after {revoked:true}');
select is(pg_temp.delta8((select c from pg_temp.t8_c900), pg_temp.counts8()),
  '{"profiles": 0, "pins": 0, "assignments": 0, "audit": 1, "idem": 1}'::jsonb,
  'AC-10 / AC-20: remove writes exactly 1 audit row and 1 idempotency row, no new assignment');
select is((select md5(string_agg(r::text, ',' order by r.id)) from public.role_assignments r
            where r.id <> '00000000-0000-4000-8000-00000000b123'), (select others from pg_temp.t8_c900),
  'AC-10: no other assignment changed');
select is((select md5(string_agg(p::text, ',' order by p.id)) from public.profiles p) ||
          (select md5(string_agg(a::text, ',' order by a.user_id)) from public.auth_pins a),
  (select people from pg_temp.t8_c900), 'AC-10: profiles and auth_pins unchanged (the account is kept)');
select pg_temp."as"('S2');
select pg_temp.check_rows('select id from public.my_role_assignments', '{}',
  'AC-11: after the revoke commits, the removed staff''s next query reads 0 my_role_assignments rows');
reset role;

-- AC-10 remove: replay, state-dependent codes (after the claim) (18) ---------------------------------------
select * from pg_temp.expect8('AC-12: remove replay, same key 900 + same hash',
  pg_temp.sql_rm('CA', 900, 900, pg_temp.fx('ra:S2@A'), 'E2E left the center'),
  (select r from pg_temp.t10_r where label = 'rm900'), true);
select * from pg_temp.expect8('AC-10: CA removes S2 again with a new key',
  pg_temp.sql_rm('CA', 901, 901, pg_temp.fx('ra:S2@A'), 'E2E left the center'), pg_temp.e8('already_removed'), false);
select * from pg_temp.expect8('AC-8 / AC-10: CA removes another center_admin at A',
  pg_temp.sql_rm('CA', 902, 902, pg_temp.fx('ra:CA2@A'), 'E2E left the center'), pg_temp.e8('forbidden'), false);
select * from pg_temp.expect8('AC-10 / A-15: CA at A removes staff at active B',
  pg_temp.sql_rm('CA', 903, 903, pg_temp.fx('ra:SB@B'), 'E2E left the center'), pg_temp.e8('forbidden'), false);
select * from pg_temp.expect8('AC-10 / A-15: CA at A removes the center_admin of inactive C',
  pg_temp.sql_rm('CA', 904, 904, pg_temp.fx('ra:CA*@C'), 'E2E left the center'), pg_temp.e8('forbidden'), false);
select * from pg_temp.expect8('AC-10: CA removes own center_admin assignment',
  pg_temp.sql_rm('CA', 905, 905, pg_temp.fx('ra:CA@A'), 'E2E left the center'), pg_temp.e8('cannot_remove_self'), false);
select * from pg_temp.expect8('AC-10: platform admin PA2 removes own center_admin role at B',
  pg_temp.sql_rm('PA2', 906, 906, pg_temp.fx('ra:PA2@B'), 'E2E left the center'), pg_temp.e8('cannot_remove_self'), false);
select * from pg_temp.expect8('AC-10: CA removes an already revoked row at A',
  pg_temp.sql_rm('CA', 908, 908, pg_temp.fx('ra:R@A'), 'E2E left the center'), pg_temp.e8('already_removed'), false);
select * from pg_temp.expect8('AC-10: platform admin removes an already revoked row',
  pg_temp.sql_rm('PA', 909, 909, pg_temp.fx('ra:R@A'), 'E2E left the center'), pg_temp.e8('already_removed'), false);

-- AC-8: no function removes platform_admin (2) -------------------------------------------------------------
create temp table t8_s907 as select pg_temp.state8(false) as s;
insert into pg_temp.t10_r values ('rm907',
  pg_temp.call(pg_temp.sql_rm('PA', 907, 907, pg_temp.fx('ra:PA2'), 'E2E left the center')));
select is((select r from pg_temp.t10_r where label = 'rm907'), pg_temp.e8('forbidden'),
  'AC-8 / A-16: platform admin removing another platform admin''s platform_admin row → forbidden (target-based, stored)');
select is(pg_temp.state8(false), (select s from pg_temp.t8_s907),
  'AC-8: … writes nothing (no profiles, pins, assignments or audit rows)');

-- AC-10 remove: input-only codes, before the claim (8) -----------------------------------------------------
select * from pg_temp.expect8('AC-10: remove S4 with reason null',
  pg_temp.sql_rm('CA', 910, 910, pg_temp.fx('ra:S4@A'), null), pg_temp.e8('reason_required'), true);
select * from pg_temp.expect8('AC-10: remove S4 with reason "ab"',
  pg_temp.sql_rm('CA', 911, 911, pg_temp.fx('ra:S4@A'), 'ab'), pg_temp.e8('reason_required'), true);
select * from pg_temp.expect8('AC-10: remove S4 with reason "   ab   " (2 chars after trim)',
  pg_temp.sql_rm('CA', 912, 912, pg_temp.fx('ra:S4@A'), '   ab   '), pg_temp.e8('reason_required'), true);
select * from pg_temp.expect8('AC-10: remove S4 with a 201-char reason',
  pg_temp.sql_rm('CA', 913, 913, pg_temp.fx('ra:S4@A'), repeat('r', 201)), pg_temp.e8('reason_required'), true);

-- AC-10 remove: unknown assignment → not_found, stored and replayed (A-11) (4) -----------------------------
select * from pg_temp.expect8('AC-10: platform admin removes an unknown assignment id',
  pg_temp.sql_rm('PA', 914, 914, '00000000-0000-4000-8000-00000000bdea', 'E2E left the center'), pg_temp.e8('not_found'), false);
select is(pg_temp.call(pg_temp.sql_rm('PA', 914, 914, '00000000-0000-4000-8000-00000000bdea', 'E2E left the center')),
  pg_temp.e8('not_found'), 'A-11: replay key 914 → not_found');
select is((select response from public.idempotency_keys where actor_id = pg_temp.fx('PA') and key = pg_temp.k(914)),
  pg_temp.e8('not_found'), 'A-11: key 914 holds not_found as its stored response');

-- AC-10 / AC-16 remove: gate before anything else (14) -----------------------------------------------------
select * from pg_temp.expect8('AC-10: staff S removes S4',
  pg_temp.sql_rm('S', 915, 915, pg_temp.fx('ra:S4@A'), 'E2E left the center'), pg_temp.e8('forbidden'), true);
select * from pg_temp.expect8('AC-10: member M removes S4',
  pg_temp.sql_rm('M', 916, 916, pg_temp.fx('ra:S4@A'), 'E2E left the center'), pg_temp.e8('forbidden'), true);
select * from pg_temp.expect8('AC-16: pending staff T removes S4',
  pg_temp.sql_rm('T', 917, 917, pg_temp.fx('ra:S4@A'), 'E2E left the center'), pg_temp.e8('pin_change_required'), true);
select * from pg_temp.expect8('AC-10 / A-15: CA* (admin only of inactive C) removes staff SC at C',
  pg_temp.sql_rm('CA*', 918, 918, pg_temp.fx('ra:SC@C'), 'E2E left the center'), pg_temp.e8('forbidden'), true);
select * from pg_temp.expect8('AC-10: staff S removes own assignment (gate before cannot_remove_self)',
  pg_temp.sql_rm('S', 919, 919, pg_temp.fx('ra:S@A'), 'E2E left the center'), pg_temp.e8('forbidden'), true);
select * from pg_temp.expect8('AC-16: pending platform admin PP removes S4',
  pg_temp.sql_rm('PP', 920, 920, pg_temp.fx('ra:S4@A'), 'E2E left the center'), pg_temp.e8('pin_change_required'), true);
select * from pg_temp.expect8('AC-10: staff of B (SB) removes S4',
  pg_temp.sql_rm('SB', 921, 921, pg_temp.fx('ra:S4@A'), 'E2E left the center'), pg_temp.e8('forbidden'), true);

-- A-12 remove: null actor, malformed hash, null assignment id → invalid_request, not stored (6) ------------
select * from pg_temp.expect8('A-12: remove with null p_actor',
  pg_temp.sql_rm_raw(null, pg_temp.k(922), pg_temp.h(922), pg_temp.fx('ra:S4@A'), 'E2E left the center'),
  pg_temp.e8('invalid_request'), true);
select * from pg_temp.expect8('A-12: remove with a 63-char request hash',
  pg_temp.sql_rm_raw(pg_temp.fx('PA'), pg_temp.k(923), left(pg_temp.h(923), 63), pg_temp.fx('ra:S4@A'), 'E2E left the center'),
  pg_temp.e8('invalid_request'), true);
select * from pg_temp.expect8('A-12: remove with null p_assignment_id',
  pg_temp.sql_rm('PA', 924, 924, null, 'E2E left the center'), pg_temp.e8('invalid_request'), true);

-- AC-10 platform admin removes staff / center_admin anywhere (4) -------------------------------------------
select is(pg_temp.call(pg_temp.sql_rm('PA', 930, 930, pg_temp.fx('ra:S3@A'), 'E2E moved away')),
  jsonb_build_object('ok', true, 'assignmentId', pg_temp.fx('ra:S3@A')), 'AC-10: platform admin removes staff at A → ok');
select is((select jsonb_build_object('actor_role', actor_role, 'action', action, 'center_id', center_id, 'reason', reason)
             from public.audit_events where actor_id = pg_temp.fx('PA') and request_id = pg_temp.k(930)),
  jsonb_build_object('actor_role', 'platform_admin', 'action', 'role.removed', 'center_id', pg_temp.fx('A'), 'reason', 'E2E moved away'),
  'AC-10: role.removed row with actor_role platform_admin and the reason');
select is(pg_temp.call(pg_temp.sql_rm('PA', 931, 931, pg_temp.fx('ra:CA2@A'), 'E2E moved away')),
  jsonb_build_object('ok', true, 'assignmentId', pg_temp.fx('ra:CA2@A')), 'AC-8 / AC-10: platform admin removes a center_admin at A → ok');
select is((select jsonb_build_object('revoked', revoked_at is not null, 'revoked_by', revoked_by)
             from public.role_assignments where id = pg_temp.fx('ra:CA2@A')),
  jsonb_build_object('revoked', true, 'revoked_by', pg_temp.fx('PA')), 'AC-10: the center_admin row is revoked by the platform admin');

-- AC-20 totals for section 8 (1) ---------------------------------------------------------------------------
select is((select count(*)::int from public.audit_events) - (select n::int from pg_temp.t8_audit0), 12,
  'AC-20: section 8 wrote exactly 12 audit rows (5 matrix creates, 3 attaches, cost-10 create, 3 removals); none for any error, check or replay');


-- =========================================================================================================
-- Step 9 (M3 part 3): public.admin_reset_pin. AC-17 (allow / deny matrix, effect, one account.pin_reset row),
-- AC-12 (replay / idempotency_conflict), AC-16 (pending actor; target gated after the reset), AC-20.
-- Signature (spec M3): admin_reset_pin(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid,
--     p_user_id uuid, p_temp_pin_hash text, p_reason text) returns jsonb  → {ok:true, userId}
-- A-11 / A-12 / A-15 order: codes that depend only on the inputs and the actor (null ids → invalid_request,
-- hash regex → invalid_request, reason_required, gate, CA not admin at p_center_id → forbidden, self → forbidden)
-- are decided before the claim and write nothing at all (no idempotency row). Target-state codes (`for share` of
-- the target's active assignment at p_center_id after the claim: not_found, target-based forbidden) are stored.
-- [Uncertain] ONE assertion depends on `delete from auth.sessions` inside the definer (spec Risks): it is tagged
-- "[Uncertain: auth.sessions delete]". If the spec fallback is taken (builder removes the delete), only that line
-- goes red: the builder logs `Blocked - needs tester`, and the tester proposes removing that single line to the
-- owner (plan step 9 / T-3, possible 9th change). No other line here touches auth.sessions except the guard
-- "another user's session is untouched" (green either way).
-- Keys 14xx. Test numbers +91 90000 014xx only.
create temp table t9_audit0 as select count(*) as n from public.audit_events;

-- personas: P1 staff@A (locked, with 2 sessions) · P2 staff@A · P3 center_admin@A · P4 staff@A + center_admin@B
-- P5 staff@B · P6 staff@A (never reset successfully; holds the guard session)
insert into auth.users (id, instance_id, aud, role, email, phone)
select ('00000000-0000-4000-8000-0000000014' || n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated',
       'authenticated', 'u-14' || n || '@users.wellnesspass.invalid', '9190000014' || n
  from unnest(array['01', '02', '03', '04', '05', '06']) n;
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000001401', 'E2E Tmp Reset 1401', '+919000001401'),
  ('00000000-0000-4000-8000-000000001402', 'E2E Tmp Reset 1402', '+919000001402'),
  ('00000000-0000-4000-8000-000000001403', 'E2E Tmp Reset 1403', '+919000001403'),
  ('00000000-0000-4000-8000-000000001404', 'E2E Tmp Reset 1404', '+919000001404'),
  ('00000000-0000-4000-8000-000000001405', 'E2E Tmp Reset 1405', '+919000001405'),
  ('00000000-0000-4000-8000-000000001406', 'E2E Tmp Reset 1406', '+919000001406');
insert into public.auth_pins (user_id, pin_hash, must_change_pin, failed_attempts, locked_until, updated_at)
select ('00000000-0000-4000-8000-0000000014' || n)::uuid, 'e2e-t10-hash-14' || n, false,
       case when n = '01' then 5 when n = '06' then 2 else 0 end,
       case when n = '01' then now() + interval '10 minutes' end,
       timestamptz '2026-11-01 00:00:00+00'
  from unnest(array['01', '02', '03', '04', '05', '06']) n;
insert into public.role_assignments (id, user_id, role, center_id, created_by) values
  ('00000000-0000-4000-8000-00000000b401', '00000000-0000-4000-8000-000000001401', 'staff',        '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000803'),
  ('00000000-0000-4000-8000-00000000b402', '00000000-0000-4000-8000-000000001402', 'staff',        '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000803'),
  ('00000000-0000-4000-8000-00000000b403', '00000000-0000-4000-8000-000000001403', 'center_admin', '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000804'),
  ('00000000-0000-4000-8000-00000000b404', '00000000-0000-4000-8000-000000001404', 'staff',        '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000803'),
  ('00000000-0000-4000-8000-00000000b414', '00000000-0000-4000-8000-000000001404', 'center_admin', '00000000-0000-4000-8000-0000000c0802', '00000000-0000-4000-8000-000000000804'),
  ('00000000-0000-4000-8000-00000000b405', '00000000-0000-4000-8000-000000001405', 'staff',        '00000000-0000-4000-8000-0000000c0802', '00000000-0000-4000-8000-000000000804'),
  ('00000000-0000-4000-8000-00000000b406', '00000000-0000-4000-8000-000000001406', 'staff',        '00000000-0000-4000-8000-0000000c0801', '00000000-0000-4000-8000-000000000803');
insert into pg_temp.iso_fx (label, id) values
  ('P1', '00000000-0000-4000-8000-000000001401'), ('P2', '00000000-0000-4000-8000-000000001402'),
  ('P3', '00000000-0000-4000-8000-000000001403'), ('P4', '00000000-0000-4000-8000-000000001404'),
  ('P5', '00000000-0000-4000-8000-000000001405'), ('P6', '00000000-0000-4000-8000-000000001406'),
  ('ra:P1@A', '00000000-0000-4000-8000-00000000b401'), ('ra:P2@A', '00000000-0000-4000-8000-00000000b402'),
  ('ra:P3@A', '00000000-0000-4000-8000-00000000b403'), ('ra:P4@A', '00000000-0000-4000-8000-00000000b404'),
  ('ra:P4@B', '00000000-0000-4000-8000-00000000b414'), ('ra:P5@B', '00000000-0000-4000-8000-00000000b405'),
  ('ra:P6@A', '00000000-0000-4000-8000-00000000b406');
-- refresh sessions (only id + user_id, so the insert fits the hosted GoTrue table and any later column set)
insert into auth.sessions (id, user_id) values
  ('00000000-0000-4000-8000-00000000d401', '00000000-0000-4000-8000-000000001401'),
  ('00000000-0000-4000-8000-00000000d402', '00000000-0000-4000-8000-000000001401'),
  ('00000000-0000-4000-8000-00000000d406', '00000000-0000-4000-8000-000000001406');

-- step-9 helpers ------------------------------------------------------------------------------------------
create function pg_temp.sql_reset_raw(p_actor uuid, p_key uuid, p_hash text, p_center uuid, p_user uuid,
                                      p_pin_hash text, p_reason text) returns text language sql as $$
  select format('select public.admin_reset_pin(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::text, %L::text)',
                p_actor, p_key, p_hash, p_center, p_user, p_pin_hash, p_reason) $$;
create function pg_temp.sql_reset(p_actor text, p_key int, p_hash int, p_center uuid, p_user uuid, p_pin_hash text,
                                  p_reason text) returns text language sql as $$
  select pg_temp.sql_reset_raw(pg_temp.fx(p_actor), pg_temp.k(p_key), pg_temp.h(p_hash), p_center, p_user,
                               p_pin_hash, p_reason) $$;
create function pg_temp.pins9(p_user uuid) returns jsonb language sql as $$
  select jsonb_build_object('pin_hash', pin_hash, 'must_change_pin', must_change_pin,
                            'failed_attempts', failed_attempts, 'locked_until', locked_until)
    from public.auth_pins where user_id = p_user $$;
create function pg_temp.ok9(p_user uuid) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', true, 'userId', p_user) $$;

-- catalog: signature, attributes, EXECUTE (5) -------------------------------------------------------------
select is(pg_temp.returns_of('public.admin_reset_pin(uuid, uuid, text, uuid, uuid, text, text)'), 'jsonb',
  'public.admin_reset_pin(p_actor, p_request_id, p_request_hash, p_center_id, p_user_id, p_temp_pin_hash, p_reason) returns jsonb');
select is_empty($$
  select 1 from (select to_regprocedure('public.admin_reset_pin(uuid, uuid, text, uuid, uuid, text, text)') as f) x
    left join pg_proc p on p.oid = x.f
   where p.oid is null
      or not (p.prosecdef and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
              and coalesce(p.proconfig @> array['search_path=""'], false))
$$, 'admin_reset_pin exists and is plpgsql, SECURITY DEFINER, search_path ''''');
select ok(coalesce((select has_function_privilege('service_role', f, 'EXECUTE')
                           and not has_function_privilege('anon', f, 'EXECUTE')
                           and not has_function_privilege('authenticated', f, 'EXECUTE')
                           and not pg_temp.public_execute(f)
                      from (select to_regprocedure('public.admin_reset_pin(uuid, uuid, text, uuid, uuid, text, text)') as f) x
                     where f is not null), false),
  'admin_reset_pin: EXECUTE for service_role only (not public, anon, authenticated)');
set local role anon;
select throws_ok($$ select public.admin_reset_pin(gen_random_uuid(), gen_random_uuid(), repeat('a', 64), gen_random_uuid(),
                    gen_random_uuid(), 'x', 'E2E forgot PIN') $$,
  '42501', null, 'anon EXECUTE admin_reset_pin → 42501');
reset role;
select pg_temp."as"('PA');
select throws_ok($$ select public.admin_reset_pin(gen_random_uuid(), gen_random_uuid(), repeat('a', 64), gen_random_uuid(),
                    gen_random_uuid(), 'x', 'E2E forgot PIN') $$,
  '42501', null, 'authenticated (even a platform admin) EXECUTE admin_reset_pin → 42501');
reset role;

-- AC-17 effect: CA resets staff-only P1 at own active A (18) ----------------------------------------------
select pg_temp."as"('P1');
select pg_temp.check_rows('select id from public.my_role_assignments', '{ra:P1@A}',
  'AC-16 sanity: P1 before the reset reads my_role_assignments {staff@A}');
reset role;
select is((select count(*)::int from auth.sessions where user_id = pg_temp.fx('P1')), 2,
  'precondition: P1 holds 2 auth.sessions rows before the reset');
create temp table t9_c1401 as
  select pg_temp.counts8() as c,
         (select md5(string_agg(a::text, ',' order by a.user_id)) from public.auth_pins a
           where a.user_id <> pg_temp.fx('P1')) as other_pins,
         (select md5(string_agg(p::text, ',' order by p.id)) from public.profiles p) ||
         (select md5(string_agg(r::text, ',' order by r.id)) from public.role_assignments r) as people;
insert into pg_temp.t10_r values ('rp1',
  pg_temp.call(pg_temp.sql_reset('CA', 1401, 1401, pg_temp.fx('A'), pg_temp.fx('P1'), pg_temp.bh('08'), 'E2E forgot PIN')));
select is((select r from pg_temp.t10_r where label = 'rp1'), pg_temp.ok9(pg_temp.fx('P1')),
  'AC-17: CA resets the PIN of staff-only P1 at own active A → {ok:true, userId}');
select is(pg_temp.pins9(pg_temp.fx('P1')),
  jsonb_build_object('pin_hash', pg_temp.bh('08'), 'must_change_pin', true, 'failed_attempts', 0, 'locked_until', null),
  'AC-17: new temporary hash as passed, must_change_pin=true, failed_attempts 0, locked_until null (lockout cleared)');
select is((select updated_at from public.auth_pins where user_id = pg_temp.fx('P1')), now(),
  'AC-17: auth_pins.updated_at = now()');
select is((select to_jsonb(a) - 'id' - 'occurred_at' from public.audit_events a
            where a.actor_id = pg_temp.fx('CA') and a.request_id = pg_temp.k(1401)),
  jsonb_build_object('actor_id', pg_temp.fx('CA'), 'actor_role', 'center_admin', 'action', 'account.pin_reset',
    'object_type', 'account', 'object_id', pg_temp.fx('P1'), 'center_id', pg_temp.fx('A'), 'reason', 'E2E forgot PIN',
    'before', '{"must_change_pin": false, "locked": true}'::jsonb,
    'after', '{"must_change_pin": true, "locked": false}'::jsonb, 'request_id', pg_temp.k(1401)),
  'AC-17: 1 account.pin_reset row: center_admin, account/user id, center A, reason, before {must_change_pin:false, locked:true}, after {must_change_pin:true, locked:false}');
select ok((select coalesce(a.after::text, '') || coalesce(a.before::text, '') from public.audit_events a
            where a.actor_id = pg_temp.fx('CA') and a.request_id = pg_temp.k(1401))
          !~ '9000001401|E2E Tmp Reset|\$2[aby]\$|E2EtestOnly|e2e-t10-hash',
  'AC-17 / AC-33: the account.pin_reset row holds no PIN hash, phone or name');
select is(pg_temp.delta8((select c from pg_temp.t9_c1401), pg_temp.counts8()),
  '{"profiles": 0, "pins": 0, "assignments": 0, "audit": 1, "idem": 1}'::jsonb,
  'AC-17 / AC-20: reset writes exactly 1 audit row and 1 idempotency row (auth_pins updated, not inserted)');
select is((select md5(string_agg(a::text, ',' order by a.user_id)) from public.auth_pins a
            where a.user_id <> pg_temp.fx('P1')), (select other_pins from pg_temp.t9_c1401),
  'AC-17: no other auth_pins row changed');
select is((select md5(string_agg(p::text, ',' order by p.id)) from public.profiles p) ||
          (select md5(string_agg(r::text, ',' order by r.id)) from public.role_assignments r),
  (select people from pg_temp.t9_c1401), 'AC-17: profiles and role_assignments unchanged (P1 keeps staff at A)');
select is((select jsonb_build_object('hash', request_hash, 'response', response) from public.idempotency_keys
            where actor_id = pg_temp.fx('CA') and key = pg_temp.k(1401)),
  jsonb_build_object('hash', pg_temp.h(1401), 'response', (select r from pg_temp.t10_r where label = 'rp1')),
  'AC-12: the reset response is stored under (actor, key) with the request hash');
select is((select count(*)::int from auth.sessions where user_id = pg_temp.fx('P1')), 0,
  'AC-17 [Uncertain: auth.sessions delete]: the target''s auth.sessions rows are 0 after the reset (refresh sessions revoked)');
select is((select count(*)::int from auth.sessions where user_id = pg_temp.fx('P6')), 1,
  'AC-17: another user''s auth.sessions row is untouched');
select pg_temp."as"('P1');
select pg_temp.check_rows('select id from public.my_role_assignments', '{}',
  'AC-16: after the reset, P1''s existing claims read 0 my_role_assignments rows');
reset role;
select * from pg_temp.expect8('AC-12: reset replay, same key 1401 + same hash',
  pg_temp.sql_reset('CA', 1401, 1401, pg_temp.fx('A'), pg_temp.fx('P1'), pg_temp.bh('08'), 'E2E forgot PIN'),
  (select r from pg_temp.t10_r where label = 'rp1'), true);
select * from pg_temp.expect8('AC-12: reset, same key 1401 + different hash',
  pg_temp.sql_reset('CA', 1401, 1499, pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('idempotency_conflict'), true);

-- AC-17 platform admin: any non-PA center role at the given center (7) ------------------------------------
select is(pg_temp.call(pg_temp.sql_reset('PA', 1410, 1410, pg_temp.fx('A'), pg_temp.fx('P2'), pg_temp.bh('08'), 'E2E new phone')),
  pg_temp.ok9(pg_temp.fx('P2')), 'AC-17: platform admin resets staff P2 at A → ok');
select is((select jsonb_build_object('actor_role', actor_role, 'action', action, 'object_id', object_id,
                                     'center_id', center_id, 'reason', reason)
             from public.audit_events where actor_id = pg_temp.fx('PA') and request_id = pg_temp.k(1410)),
  jsonb_build_object('actor_role', 'platform_admin', 'action', 'account.pin_reset', 'object_id', pg_temp.fx('P2'),
                     'center_id', pg_temp.fx('A'), 'reason', 'E2E new phone'),
  'AC-17: account.pin_reset row with actor_role platform_admin, center A and the reason');
select is((select must_change_pin from public.auth_pins where user_id = pg_temp.fx('P2')), true,
  'AC-17: P2 must_change_pin=true');
select is(pg_temp.call(pg_temp.sql_reset('PA', 1411, 1411, pg_temp.fx('A'), pg_temp.fx('P3'), pg_temp.bh('08'), 'E2E new phone')),
  pg_temp.ok9(pg_temp.fx('P3')), 'AC-17: platform admin resets center_admin P3 at A → ok');
select is((select jsonb_build_object('before', before, 'after', after) from public.audit_events
            where actor_id = pg_temp.fx('PA') and request_id = pg_temp.k(1411)),
  '{"before": {"must_change_pin": false, "locked": false}, "after": {"must_change_pin": true, "locked": false}}'::jsonb,
  'AC-17: unlocked target → before {must_change_pin:false, locked:false}, after {must_change_pin:true, locked:false}');
select is(pg_temp.call(pg_temp.sql_reset('PA', 1412, 1412, pg_temp.fx('B'), pg_temp.fx('P5'), pg_temp.bh('10'), 'E2E new phone')),
  pg_temp.ok9(pg_temp.fx('P5')), 'AC-17: platform admin resets staff P5 at B (cost-10 hash) → ok');
select is((select pin_hash from public.auth_pins where user_id = pg_temp.fx('P5')), pg_temp.bh('10'),
  'AC-17: the cost-10 temporary hash is stored as passed');

-- AC-17 target-based forbidden: decided after the claim, stored (A-11) (7) --------------------------------
select * from pg_temp.expect8('AC-17: CA resets center_admin P3 at A',
  pg_temp.sql_reset('CA', 1420, 1420, pg_temp.fx('A'), pg_temp.fx('P3'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), false);
select is((select response from public.idempotency_keys where actor_id = pg_temp.fx('CA') and key = pg_temp.k(1420)),
  pg_temp.e8('forbidden'), 'A-11: target-based forbidden is stored as key 1420''s response');
select * from pg_temp.expect8('AC-17: CA resets P4 (staff at A, center_admin at B: holds center_admin anywhere)',
  pg_temp.sql_reset('CA', 1421, 1421, pg_temp.fx('A'), pg_temp.fx('P4'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), false);
select * from pg_temp.expect8('AC-17: platform admin resets PA2 (platform admin, center_admin at B) at B',
  pg_temp.sql_reset('PA', 1422, 1422, pg_temp.fx('B'), pg_temp.fx('PA2'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), false);

-- AC-17 self → forbidden; input + actor only, before the claim (4) ----------------------------------------
select * from pg_temp.expect8('AC-17: CA resets own PIN at A',
  pg_temp.sql_reset('CA', 1425, 1425, pg_temp.fx('A'), pg_temp.fx('CA'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), true);
select * from pg_temp.expect8('AC-17: platform admin PA2 resets own PIN at B (holds center_admin at B)',
  pg_temp.sql_reset('PA2', 1426, 1426, pg_temp.fx('B'), pg_temp.fx('PA2'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), true);

-- AC-17 target without an active role at the center → not_found, stored and replayed (A-11) (12) ---------
select * from pg_temp.expect8('AC-17: CA resets SB (staff only at B) at A',
  pg_temp.sql_reset('CA', 1430, 1430, pg_temp.fx('A'), pg_temp.fx('SB'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('not_found'), false);
select is(pg_temp.call(pg_temp.sql_reset('CA', 1430, 1430, pg_temp.fx('A'), pg_temp.fx('SB'), pg_temp.bh('08'), 'E2E forgot PIN')),
  pg_temp.e8('not_found'), 'A-11: replay key 1430 → not_found');
select is((select response from public.idempotency_keys where actor_id = pg_temp.fx('CA') and key = pg_temp.k(1430)),
  pg_temp.e8('not_found'), 'A-11: key 1430 holds not_found as its stored response');
select * from pg_temp.expect8('AC-17: platform admin resets member M (no role) at A',
  pg_temp.sql_reset('PA', 1431, 1431, pg_temp.fx('A'), pg_temp.fx('M'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('not_found'), false);
select * from pg_temp.expect8('AC-17: platform admin resets R (revoked staff at A) at A',
  pg_temp.sql_reset('PA', 1432, 1432, pg_temp.fx('A'), pg_temp.fx('R'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('not_found'), false);
select * from pg_temp.expect8('AC-17: platform admin resets an unknown user id at A',
  pg_temp.sql_reset('PA', 1433, 1433, pg_temp.fx('A'), '00000000-0000-4000-8000-00000000dead', pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('not_found'), false);
select * from pg_temp.expect8('AC-17: platform admin resets P5 (staff only at B) at A',
  pg_temp.sql_reset('PA', 1434, 1434, pg_temp.fx('A'), pg_temp.fx('P5'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('not_found'), false);

-- AC-17 / AC-16 / A-15 actor gate and per-center authZ, before the claim (14) -----------------------------
select * from pg_temp.expect8('AC-17: staff S resets P6',
  pg_temp.sql_reset('S', 1440, 1440, pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), true);
select * from pg_temp.expect8('AC-17: member M resets P6',
  pg_temp.sql_reset('M', 1441, 1441, pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), true);
select * from pg_temp.expect8('AC-17: staff of B (SB) resets P5 at B',
  pg_temp.sql_reset('SB', 1442, 1442, pg_temp.fx('B'), pg_temp.fx('P5'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), true);
select * from pg_temp.expect8('AC-16: pending staff T resets P6',
  pg_temp.sql_reset('T', 1443, 1443, pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('pin_change_required'), true);
select * from pg_temp.expect8('AC-16: pending platform admin PP resets P6',
  pg_temp.sql_reset('PP', 1444, 1444, pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('pin_change_required'), true);
select * from pg_temp.expect8('AC-17 / A-15: CA at A resets staff P5 at active B',
  pg_temp.sql_reset('CA', 1445, 1445, pg_temp.fx('B'), pg_temp.fx('P5'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), true);
select * from pg_temp.expect8('AC-17 / A-15: CA* (admin only of inactive C) resets staff SC at C',
  pg_temp.sql_reset('CA*', 1446, 1446, pg_temp.fx('C'), pg_temp.fx('SC'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('forbidden'), true);

-- AC-17 reason_required, before the claim (8) -------------------------------------------------------------
select * from pg_temp.expect8('AC-17: reset P6 with reason null',
  pg_temp.sql_reset('CA', 1450, 1450, pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), null),
  pg_temp.e8('reason_required'), true);
select * from pg_temp.expect8('AC-17: reset P6 with reason "ab"',
  pg_temp.sql_reset('CA', 1451, 1451, pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), 'ab'),
  pg_temp.e8('reason_required'), true);
select * from pg_temp.expect8('AC-17: reset P6 with reason "   ab   " (2 chars after trim)',
  pg_temp.sql_reset('CA', 1452, 1452, pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), '   ab   '),
  pg_temp.e8('reason_required'), true);
select * from pg_temp.expect8('AC-17: reset P6 with a 201-char reason',
  pg_temp.sql_reset('CA', 1453, 1453, pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), repeat('r', 201)),
  pg_temp.e8('reason_required'), true);

-- AC-17 bad temporary hash → invalid_request, input-only, before the claim (6) ----------------------------
select * from pg_temp.expect8('AC-17: reset P6 with temp hash "x"',
  pg_temp.sql_reset('CA', 1455, 1455, pg_temp.fx('A'), pg_temp.fx('P6'), 'x', 'E2E forgot PIN'),
  pg_temp.e8('invalid_request'), true);
select * from pg_temp.expect8('AC-17: reset P6 with a 1-digit bcrypt cost ("$2b$8$…")',
  pg_temp.sql_reset('CA', 1456, 1456, pg_temp.fx('A'), pg_temp.fx('P6'),
                    '$2b$8$' || rpad('E2EtestOnlyNotARealBcryptHash', 53, 'x'), 'E2E forgot PIN'),
  pg_temp.e8('invalid_request'), true);
select * from pg_temp.expect8('AC-17: reset P6 with a null temp hash',
  pg_temp.sql_reset('CA', 1457, 1457, pg_temp.fx('A'), pg_temp.fx('P6'), null, 'E2E forgot PIN'),
  pg_temp.e8('invalid_request'), true);

-- A-12 reset: null actor / key, malformed request hash, null ids → invalid_request, not stored (10) -------
select * from pg_temp.expect8('A-12: reset with null p_actor',
  pg_temp.sql_reset_raw(null, pg_temp.k(1460), pg_temp.h(1460), pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('invalid_request'), true);
select * from pg_temp.expect8('A-12: reset with null p_request_id',
  pg_temp.sql_reset_raw(pg_temp.fx('CA'), null, pg_temp.h(1461), pg_temp.fx('A'), pg_temp.fx('P6'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('invalid_request'), true);
select * from pg_temp.expect8('A-12: reset with an uppercase request hash',
  pg_temp.sql_reset_raw(pg_temp.fx('CA'), pg_temp.k(1462), upper(pg_temp.h(1462)), pg_temp.fx('A'), pg_temp.fx('P6'),
                        pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('invalid_request'), true);
select * from pg_temp.expect8('A-12: reset with null p_center_id',
  pg_temp.sql_reset('PA', 1463, 1463, null, pg_temp.fx('P6'), pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('invalid_request'), true);
select * from pg_temp.expect8('A-12: reset with null p_user_id',
  pg_temp.sql_reset('PA', 1464, 1464, pg_temp.fx('A'), null, pg_temp.bh('08'), 'E2E forgot PIN'),
  pg_temp.e8('invalid_request'), true);

-- AC-20 totals for section 9 (1) ---------------------------------------------------------------------------
select is((select count(*)::int from public.audit_events) - (select n::int from pg_temp.t9_audit0), 4,
  'AC-20: section 9 wrote exactly 4 audit rows (4 successful resets); none for any error or replay');

select * from finish();
rollback;
