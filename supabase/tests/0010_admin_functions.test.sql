-- 02 step 7 (M3 part 1): idempotency core + center functions.
-- Spec Data model → M3 (`private.idem_claim`, `private.idem_complete`, `private.actor_gate`,
-- `public.idempotent_response`, `public.admin_create_center`, `public.admin_set_center_active`).
-- AC-1, AC-2, AC-5 (SQL side), AC-12 (replay / idempotency_conflict), AC-16 (pending-PIN actor),
-- AC-20 (exactly 1 audit row per success, 0 on error, 0 after rollback).
-- Steps 8 and 9 append the account/role and reset sections to this file; this center section must stay green.
-- Step 7b (A-11..A-14) appends section "7b" (56 cases) after the center section; the 120 center cases are unchanged.
--
-- Calls run as service_role with service-role claims (as the console-admin Edge Function will), so a function
-- that reads auth.uid() instead of p_actor fails here. Business errors must RETURN {"ok":false,"code":…};
-- pg_temp.call turns an unexpected raise into {"raised": sqlstate, …} so the case reports not ok instead of
-- aborting. A missing function (42883) still aborts the file: that is the expected red before the build.
-- Fixtures and personas: test-utils/isolation_prelude.psql (M, S, CA, PA, T, CA*, centers A, B, C) plus
-- PP (platform_admin with must_change_pin) and PA2 (second platform admin). Test numbers +91 90000 010xx only.
begin;
create extension if not exists pgtap with schema extensions;
select plan(176);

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

select * from finish();
rollback;
