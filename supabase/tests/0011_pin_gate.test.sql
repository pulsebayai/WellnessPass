-- 02 step 9 (M3 part 3): the pending-PIN gate end to end, and the PIN-change SQL function.
-- Test change #9 (A-45 option A, owner 3 Dec): M5 replaces M3's complete_pin_change(uuid, text) → boolean by
-- `complete_pin_change_checked(p_user_id uuid, p_expected_hash text, p_new_pin_hash text) returns text`
-- ('ok' | 'stale' | 'not_required'). Every call here passes the stored hash as expected (the hash pin-change
-- verified), so each case keeps its meaning: true → 'ok', false → 'not_required'. The CAS itself is 0014.
-- Called only by the pin-change Edge Function after a correct PIN: `update auth_pins set pin_hash,
-- must_change_pin=false, failed_attempts=0, locked_until=null, updated_at=now() where user_id=p_user_id and
-- must_change_pin [and pin_hash = expected]`; one `account.pin_changed` row (actor = the user, actor_role 'self',
-- object account/user, center null, before {must_change_pin:true}, after {must_change_pin:false}).
-- AC-14 (SQL side), AC-16 (claims issued before a reset read 0 rows from every table and view; after the change a
-- new sign-in reads again, the old session stays dead: test change #10, A-46 / D-34), AC-17 (reset via
-- admin_reset_pin gates the target), AC-20 (one audit row per success, none otherwise).
-- Section order is deliberate: complete_pin_change_checked runs first (on the prelude's pending staff T), so the
-- expected red before the build is `function public.complete_pin_change_checked(uuid, text, text) does not exist`
-- (42883 aborts the file); the admin_reset_pin section follows.
-- Calls run as service_role with service-role claims, as the Edge Functions will. Unexpected raises become
-- {"raised": sqlstate, …} via pg_temp.call; a missing function still aborts the file.
-- Fixtures: test-utils/isolation_prelude.psql (S staff@A, CA center_admin@A, T staff@A with must_change_pin).
-- Test numbers +91 90000 008xx (prelude) only; no new users.
begin;
create extension if not exists pgtap with schema extensions;
select plan(32);

\ir test-utils/isolation_prelude.psql

-- helpers -------------------------------------------------------------------------------------------------
create function pg_temp.k(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000a' || lpad(p_n::text, 4, '0'))::uuid $$;
create function pg_temp.h(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t11-request-' || p_n, 'UTF8')), 'hex') $$;
-- bcrypt-shaped test values (spec regex ^\$2[aby]\$[0-9]{2}\$.{53}$; not hashes of any PIN)
create function pg_temp.bh(p_tag text) returns text language sql immutable as $$
  select '$2b$08$' || rpad('E2EtestOnlyNotARealBcrypt' || p_tag, 53, 'x') $$;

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
create function pg_temp.sql_change(p_user uuid, p_hash text) returns text language sql as $$
  select format('select to_jsonb(public.complete_pin_change_checked(%L::uuid, (select pin_hash from public.auth_pins where user_id = %L::uuid), %L::text))', p_user, p_user, p_hash) $$;
create function pg_temp.pins(p_user uuid) returns jsonb language sql as $$
  select jsonb_build_object('pin_hash', pin_hash, 'must_change_pin', must_change_pin,
                            'failed_attempts', failed_attempts, 'locked_until', locked_until)
    from public.auth_pins where user_id = p_user $$;
-- everything complete_pin_change_checked may write
create function pg_temp.state() returns text language sql as $$
  select concat_ws(' | ',
    'pins ' || (select md5(coalesce(string_agg(a::text, ',' order by a.user_id), '')) from public.auth_pins a),
    'profiles ' || (select md5(coalesce(string_agg(p::text, ',' order by p.id), '')) from public.profiles p),
    'audit ' || (select count(*) from public.audit_events)) $$;
-- AC-16: every public table / view the current role may read, and which of them return rows (0008 pattern)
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
create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE') $$;

create temp table t11_r (label text primary key, r jsonb);
create temp table t11_audit0 as select count(*) as n from public.audit_events;

-- catalog (5) ---------------------------------------------------------------------------------------------
select is((select format_type(p.prorettype, null) from pg_proc p
            where p.oid = to_regprocedure('public.complete_pin_change_checked(uuid, text, text)')), 'text',
  'public.complete_pin_change_checked(p_user_id uuid, p_expected_hash text, p_new_pin_hash text) returns text');
select ok(coalesce((select p.prosecdef and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
                           and coalesce(p.proconfig @> array['search_path=""'], false)
                      from pg_proc p where p.oid = to_regprocedure('public.complete_pin_change_checked(uuid, text, text)')), false),
  'complete_pin_change_checked is plpgsql, SECURITY DEFINER, search_path ''''');
select ok(coalesce((select has_function_privilege('service_role', f, 'EXECUTE')
                           and not has_function_privilege('anon', f, 'EXECUTE')
                           and not has_function_privilege('authenticated', f, 'EXECUTE')
                           and not pg_temp.public_execute(f)
                      from (select to_regprocedure('public.complete_pin_change_checked(uuid, text, text)') as f) x
                     where f is not null), false),
  'complete_pin_change_checked: EXECUTE for service_role only (not public, anon, authenticated)');
set local role anon;
select throws_ok($$ select public.complete_pin_change_checked(gen_random_uuid(), 'x', 'x') $$,
  '42501', null, 'anon EXECUTE complete_pin_change_checked → 42501');
reset role;
select pg_temp."as"('T');
select throws_ok($$ select public.complete_pin_change_checked((select auth.uid()), 'x', 'x') $$,
  '42501', null, 'authenticated (the pending user themself) EXECUTE complete_pin_change_checked → 42501');
reset role;

-- AC-14 complete_pin_change_checked on pending T: bad hash → no write (6) -----------------------------------------
-- T is locked mid-change (failed_attempts 4, locked_until in the future) so the clear is observable.
update public.auth_pins set pin_hash = 'e2e-t11-temp-hash', failed_attempts = 4,
       locked_until = now() + interval '10 minutes', updated_at = timestamptz '2026-11-01 00:00:00+00'
 where user_id = pg_temp.fx('T');
create temp table t11_s0 as select pg_temp.state() as s;
insert into pg_temp.t11_r values ('bad_x', pg_temp.call(pg_temp.sql_change(pg_temp.fx('T'), 'x')));
select ok((select r is distinct from '"ok"'::jsonb from pg_temp.t11_r where label = 'bad_x'),
  'AC-14: complete_pin_change_checked with hash "x" does not succeed (not ''ok'', or a raise)');
select is(pg_temp.state(), (select s from pg_temp.t11_s0), 'AC-14: … hash "x" writes nothing (auth_pins, profiles, audit)');
insert into pg_temp.t11_r values ('bad_null', pg_temp.call(pg_temp.sql_change(pg_temp.fx('T'), null)));
select ok((select r is distinct from '"ok"'::jsonb from pg_temp.t11_r where label = 'bad_null'),
  'AC-14: complete_pin_change_checked with a null hash does not succeed');
select is(pg_temp.state(), (select s from pg_temp.t11_s0), 'AC-14: … null hash writes nothing');
insert into pg_temp.t11_r values ('bad_cost',
  pg_temp.call(pg_temp.sql_change(pg_temp.fx('T'), '$2b$8$' || rpad('E2EtestOnlyNotARealBcrypt', 53, 'x'))));
select ok((select r is distinct from '"ok"'::jsonb from pg_temp.t11_r where label = 'bad_cost'),
  'AC-14: complete_pin_change_checked with a 1-digit bcrypt cost does not succeed');
select is(pg_temp.state(), (select s from pg_temp.t11_s0), 'AC-14: … 1-digit cost writes nothing');

-- AC-14 complete_pin_change_checked on pending T: 'ok' once, then 'not_required' (9) ---------------------------------------
select is(pg_temp.call(pg_temp.sql_change(pg_temp.fx('T'), pg_temp.bh('T1'))), '"ok"'::jsonb,
  'AC-14: complete_pin_change_checked on a pending user (expected = stored hash) → ''ok''');
select is(pg_temp.pins(pg_temp.fx('T')),
  jsonb_build_object('pin_hash', pg_temp.bh('T1'), 'must_change_pin', false, 'failed_attempts', 0, 'locked_until', null),
  'AC-14: new hash stored, must_change_pin=false, failed_attempts 0 and locked_until null (counters cleared)');
select is((select updated_at from public.auth_pins where user_id = pg_temp.fx('T')), now(),
  'AC-14: auth_pins.updated_at = now()');
select is((select count(*)::int from public.audit_events where action = 'account.pin_changed' and object_id = pg_temp.fx('T')), 1,
  'AC-14 / AC-20: exactly 1 account.pin_changed row');
select is((select to_jsonb(a) - 'id' - 'occurred_at' - 'request_id' from public.audit_events a
            where a.action = 'account.pin_changed' and a.object_id = pg_temp.fx('T')),
  jsonb_build_object('actor_id', pg_temp.fx('T'), 'actor_role', 'self', 'action', 'account.pin_changed',
    'object_type', 'account', 'object_id', pg_temp.fx('T'), 'center_id', null, 'reason', null,
    'before', '{"must_change_pin": true}'::jsonb, 'after', '{"must_change_pin": false}'::jsonb),
  'AC-14: account.pin_changed row: actor = the user, actor_role self, account/user id, center null, reason null, before {must_change_pin:true}, after {must_change_pin:false}');
create temp table t11_s1 as select pg_temp.state() as s;
select is(pg_temp.call(pg_temp.sql_change(pg_temp.fx('T'), pg_temp.bh('T2'))), '"not_required"'::jsonb,
  'AC-14 / AC-15 not_required: a second complete_pin_change_checked for the same user → ''not_required''');
select is(pg_temp.state(), (select s from pg_temp.t11_s1),
  'AC-14: … the second call writes nothing (hash kept, no second audit row)');
select is(pg_temp.call(pg_temp.sql_change(pg_temp.fx('S'), pg_temp.bh('S1'))), '"not_required"'::jsonb,
  'AC-14: complete_pin_change_checked for a user without a pending change (S) → ''not_required''');
select is(pg_temp.state(), (select s from pg_temp.t11_s1), 'AC-14: … writes nothing');

-- AC-16 / AC-17 gate: reset via admin_reset_pin, S's claims issued before it read nothing (6) -------------
select pg_temp."as"('S');
select pg_temp.check_rows($q$ select id from public.centers $q$, '{A}', 'AC-16 sanity: S before the reset reads centers {A}');
select pg_temp.check_rows($q$ select id from public.my_role_assignments $q$, '{ra:S@A}',
  'AC-16 sanity: S before the reset reads my_role_assignments {staff@A}');
select ok(pg_temp.readable_relations() @> array['auth_pins', 'centers', 'my_role_assignments', 'profiles', 'role_assignments'],
  'AC-16 sanity: authenticated can read centers, role_assignments, profiles, auth_pins, my_role_assignments');
reset role;
insert into pg_temp.t11_r values ('reset_s',
  pg_temp.call(format('select public.admin_reset_pin(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::text, %L::text)',
                      pg_temp.fx('CA'), pg_temp.k(1), pg_temp.h(1), pg_temp.fx('A'), pg_temp.fx('S'), pg_temp.bh('S0'),
                      'E2E forgot PIN')));
select is((select r from pg_temp.t11_r where label = 'reset_s'), jsonb_build_object('ok', true, 'userId', pg_temp.fx('S')),
  'AC-17: CA resets S at A → {ok:true, userId}');
select pg_temp."as"('S');  -- the same claims S held before the reset (a JWT issued before it)
select is(pg_temp.nonempty_reads(), '{}'::text[],
  'AC-16 / AC-17: after admin_reset_pin, S''s existing claims read 0 rows from every table and view');
reset role;
select pg_temp."as"('CA');
select pg_temp.check_rows($q$ select user_id from public.auth_pins where must_change_pin $q$, '{S}',
  'AC-35: the center admin sees S flagged must_change_pin ("! Must set PIN"); T no longer is');
reset role;

-- AC-14 / AC-16: the change lifts the gate for a new sign-in; the pre-reset session stays dead (5) --------
-- Test change #10 (A-46 / D-34, owner 3 Dec): before M5 the same claims read again here; now the reset deleted
-- S's session, so those claims read nothing even after the change, and a new session (as_new) reads again.
select is(pg_temp.call(pg_temp.sql_change(pg_temp.fx('S'), pg_temp.bh('S2'))), '"ok"'::jsonb,
  'AC-14: complete_pin_change_checked after the reset → ''ok''');
select pg_temp."as"('S');  -- the same claims S held before the reset (its session was deleted by the reset)
select is(pg_temp.nonempty_reads(), '{}'::text[],
  'AC-16 / D-34: after the change, S''s claims from before the reset still read 0 rows from every table and view');
reset role;
select pg_temp.as_new('S');  -- S signs in again after the change
select pg_temp.check_rows($q$ select id from public.centers $q$, '{A}',
  'AC-16: after the change, S''s new session reads centers {A} again');
select pg_temp.check_rows($q$ select id from public.my_role_assignments $q$, '{ra:S@A}',
  'AC-16: … and my_role_assignments {staff@A} (role kept through reset and change)');
reset role;
select is((select array_agg(action order by id) from public.audit_events
            where object_id = pg_temp.fx('S')),
  array['account.pin_reset', 'account.pin_changed'],
  'AC-20: S has exactly 2 audit rows, account.pin_reset then account.pin_changed');

-- AC-20 totals (1) ----------------------------------------------------------------------------------------
select is((select count(*)::int from public.audit_events) - (select n::int from pg_temp.t11_audit0), 3,
  'AC-20: this file wrote exactly 3 audit rows (T change, S reset, S change); none for a failed or repeated call');

select * from finish();
rollback;
