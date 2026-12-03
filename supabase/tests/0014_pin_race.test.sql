-- 02 step 33b (A-45 / D-33, PIN reset races): M5 `20261203000001_pin_race.sql` (spec Data model → M5).
-- public.complete_pin_change_checked(p_user_id uuid, p_expected_hash text, p_new_pin_hash text) returns text:
--   compare-and-swap `update auth_pins … where user_id and must_change_pin and pin_hash = p_expected_hash`;
--   'ok' (stored, counters cleared, the user's auth.sessions deleted, 1 account.pin_changed row) |
--   'stale' (pending, but the stored hash is not the expected one: a reset replaced it) |
--   'not_required' (no row, or no change pending); null user / expected / new hash or a malformed new hash → 22023.
--   p_expected_hash has no format check (equality only).
-- public.pin_still_current(p_user_id uuid, p_hashes text[]) returns boolean: true only if no change is pending and
--   the stored hash is one of p_hashes (FOR SHARE row lock, so volatile); null / empty input or no row → false.
-- Option A (owner 3 Dec): the unchecked public.complete_pin_change(uuid, text) is dropped.
-- The waiting behaviour under an uncommitted reset needs two connections: supabase/tests/functions/pin-race.test.ts
-- (S1, S2). Expected red before the build: the catalog lines fail, then
-- `function public.complete_pin_change_checked(uuid, text, text) does not exist` (42883) aborts the file.
-- Calls run as service_role with service-role claims, as the Edge Functions do.
-- Fixtures: test-utils/isolation_prelude.psql (S staff@A, T staff@A pending, M member); test numbers
-- +91 90000 008xx only; no new users. Hash values below are bcrypt-shaped test strings, not hashes of any PIN.
begin;
create extension if not exists pgtap with schema extensions;
select plan(43);

\ir test-utils/isolation_prelude.psql

-- helpers -------------------------------------------------------------------------------------------------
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
create function pg_temp.sql_cas(p_user uuid, p_expected text, p_new text) returns text language sql as $$
  select format('select to_jsonb(public.complete_pin_change_checked(%L::uuid, %L::text, %L::text))',
                p_user, p_expected, p_new) $$;
create function pg_temp.sql_current(p_user uuid, p_hashes text[]) returns text language sql as $$
  select format('select to_jsonb(public.pin_still_current(%L::uuid, %L::text[]))', p_user, p_hashes) $$;
create function pg_temp.pins(p_user uuid) returns jsonb language sql as $$
  select jsonb_build_object('pin_hash', pin_hash, 'must_change_pin', must_change_pin,
                            'failed_attempts', failed_attempts, 'locked_until', locked_until)
    from public.auth_pins where user_id = p_user $$;
-- everything complete_pin_change_checked may write: auth_pins, profiles, audit rows, auth.sessions
create function pg_temp.state() returns text language sql as $$
  select concat_ws(' | ',
    'pins ' || (select md5(coalesce(string_agg(a::text, ',' order by a.user_id), '')) from public.auth_pins a),
    'profiles ' || (select md5(coalesce(string_agg(p::text, ',' order by p.id), '')) from public.profiles p),
    'audit ' || (select count(*) from public.audit_events),
    'sessions ' || (select md5(coalesce(string_agg(s.id::text || ':' || s.user_id::text, ',' order by s.id), ''))
                      from auth.sessions s)) $$;
create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE') $$;
create function pg_temp.service_only(p_sig text) returns boolean language sql stable as $$
  select coalesce((select has_function_privilege('service_role', f, 'EXECUTE')
                          and not has_function_privilege('anon', f, 'EXECUTE')
                          and not has_function_privilege('authenticated', f, 'EXECUTE')
                          and not pg_temp.public_execute(f)
                     from (select to_regprocedure(p_sig) as f) x where f is not null), false) $$;
create function pg_temp.definer_attrs(p_sig text) returns boolean language sql stable as $$
  select coalesce((select p.prosecdef and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
                          and coalesce(p.proconfig @> array['search_path=""'], false)
                     from pg_proc p where p.oid = to_regprocedure(p_sig)), false) $$;

-- catalog (11) --------------------------------------------------------------------------------------------
select is((select format_type(p.prorettype, null) from pg_proc p
            where p.oid = to_regprocedure('public.complete_pin_change_checked(uuid, text, text)')), 'text',
  'public.complete_pin_change_checked(p_user_id uuid, p_expected_hash text, p_new_pin_hash text) returns text');
select ok(pg_temp.definer_attrs('public.complete_pin_change_checked(uuid, text, text)'),
  'complete_pin_change_checked is plpgsql, SECURITY DEFINER, search_path ''''');
select ok(pg_temp.service_only('public.complete_pin_change_checked(uuid, text, text)'),
  'complete_pin_change_checked: EXECUTE for service_role only (not public, anon, authenticated)');
select is((select format_type(p.prorettype, null) from pg_proc p
            where p.oid = to_regprocedure('public.pin_still_current(uuid, text[])')), 'boolean',
  'public.pin_still_current(p_user_id uuid, p_hashes text[]) returns boolean');
select ok(pg_temp.definer_attrs('public.pin_still_current(uuid, text[])')
          and coalesce((select provolatile = 'v' from pg_proc where oid = to_regprocedure('public.pin_still_current(uuid, text[])')), false),
  'pin_still_current is plpgsql, SECURITY DEFINER, search_path '''', VOLATILE (row lock)');
select ok(pg_temp.service_only('public.pin_still_current(uuid, text[])'),
  'pin_still_current: EXECUTE for service_role only (not public, anon, authenticated)');
select ok(to_regprocedure('public.complete_pin_change(uuid, text)') is null,
  'option A: the unchecked public.complete_pin_change(uuid, text) no longer exists');
set local role anon;
select throws_ok($$ select public.complete_pin_change_checked(gen_random_uuid(), 'x', 'x') $$,
  '42501', null, 'anon EXECUTE complete_pin_change_checked → 42501');
select throws_ok($$ select public.pin_still_current(gen_random_uuid(), array['x']) $$,
  '42501', null, 'anon EXECUTE pin_still_current → 42501');
reset role;
select pg_temp."as"('T');
select throws_ok($$ select public.complete_pin_change_checked((select auth.uid()), 'x', 'x') $$,
  '42501', null, 'authenticated (the pending user themself) EXECUTE complete_pin_change_checked → 42501');
select throws_ok($$ select public.pin_still_current((select auth.uid()), array['x']) $$,
  '42501', null, 'authenticated EXECUTE pin_still_current → 42501');
reset role;

-- setup: T pending with temp hash TA, locked mid-change; T holds 2 sessions, M 1 ------------------------------
update public.auth_pins set pin_hash = pg_temp.bh('TA'), failed_attempts = 4,
       locked_until = now() + interval '10 minutes', updated_at = timestamptz '2026-11-01 00:00:00+00'
 where user_id = pg_temp.fx('T');
delete from auth.sessions where user_id in (pg_temp.fx('T'), pg_temp.fx('M'));
insert into auth.sessions (id, user_id) values
  ('00000000-0000-4000-8000-00000000e401', '00000000-0000-4000-8000-000000000805'),
  ('00000000-0000-4000-8000-00000000e402', '00000000-0000-4000-8000-000000000805'),
  ('00000000-0000-4000-8000-00000000e409', '00000000-0000-4000-8000-000000000801');
create temp table t14_s0 as select pg_temp.state() as s;
create temp table t14_audit0 as select count(*) as n from public.audit_events;

-- (7) a non-bcrypt expected value is accepted as input and does not match → 'stale' (2) -----------------------
select is(pg_temp.call(pg_temp.sql_cas(pg_temp.fx('T'), 'x', pg_temp.bh('N1'))), '"stale"'::jsonb,
  '(7) pending T, expected ''x'' (not bcrypt-shaped: no format check, no 22023) → ''stale''');
select is(pg_temp.state(), (select s from pg_temp.t14_s0), '(7) … writes nothing (auth_pins, profiles, audit, sessions)');

-- (2) pending, expected ≠ current (a reset replaced the verified hash) → 'stale' (2) ---------------------------
select is(pg_temp.call(pg_temp.sql_cas(pg_temp.fx('T'), pg_temp.bh('TB'), pg_temp.bh('N1'))), '"stale"'::jsonb,
  '(2) pending T, expected = another bcrypt-shaped hash → ''stale''');
select is(pg_temp.state(), (select s from pg_temp.t14_s0),
  '(2) … writes nothing: hash, pending flag, counters, audit and T''s 2 sessions unchanged');

-- (6) invalid input → 22023, nothing written (6) -------------------------------------------------------------
select is(pg_temp.call(pg_temp.sql_cas(null, pg_temp.bh('TA'), pg_temp.bh('N1'))) ->> 'raised', '22023',
  '(6) null user → raises 22023');
select is(pg_temp.call(pg_temp.sql_cas(pg_temp.fx('T'), null, pg_temp.bh('N1'))) ->> 'raised', '22023',
  '(6) null expected hash → raises 22023');
select is(pg_temp.call(pg_temp.sql_cas(pg_temp.fx('T'), pg_temp.bh('TA'), null)) ->> 'raised', '22023',
  '(6) null new hash → raises 22023');
select is(pg_temp.call(pg_temp.sql_cas(pg_temp.fx('T'), pg_temp.bh('TA'), 'x')) ->> 'raised', '22023',
  '(6) new hash ''x'' → raises 22023');
select is(pg_temp.call(pg_temp.sql_cas(pg_temp.fx('T'), pg_temp.bh('TA'),
                                       '$2b$8$' || rpad('E2EtestOnlyNotARealBcrypt', 53, 'x'))) ->> 'raised', '22023',
  '(6) new hash with a 1-digit bcrypt cost → raises 22023');
select is(pg_temp.state(), (select s from pg_temp.t14_s0), '(6) … none of the invalid calls wrote anything');

-- (1) pending, expected = current → 'ok' (7) ----------------------------------------------------------------
select is(pg_temp.call(pg_temp.sql_cas(pg_temp.fx('T'), pg_temp.bh('TA'), pg_temp.bh('N1'))), '"ok"'::jsonb,
  '(1) pending T, expected = stored hash → ''ok''');
select is(pg_temp.pins(pg_temp.fx('T')),
  jsonb_build_object('pin_hash', pg_temp.bh('N1'), 'must_change_pin', false, 'failed_attempts', 0, 'locked_until', null),
  '(1) new hash stored, must_change_pin=false, failed_attempts 0, locked_until null');
select is((select updated_at from public.auth_pins where user_id = pg_temp.fx('T')), now(),
  '(1) auth_pins.updated_at = now()');
select is((select count(*)::int from public.audit_events where action = 'account.pin_changed' and object_id = pg_temp.fx('T')), 1,
  '(1) exactly 1 account.pin_changed row');
select is((select to_jsonb(a) - 'id' - 'occurred_at' - 'request_id' from public.audit_events a
            where a.action = 'account.pin_changed' and a.object_id = pg_temp.fx('T')),
  jsonb_build_object('actor_id', pg_temp.fx('T'), 'actor_role', 'self', 'action', 'account.pin_changed',
    'object_type', 'account', 'object_id', pg_temp.fx('T'), 'center_id', null, 'reason', null,
    'before', '{"must_change_pin": true}'::jsonb, 'after', '{"must_change_pin": false}'::jsonb),
  '(1) account.pin_changed row: actor = the user, self, account/user, center null, reason null, before/after must_change_pin');
select is((select count(*)::int from auth.sessions where user_id = pg_temp.fx('T')), 0,
  '(1) T''s 2 sessions (minted while pending) are deleted');
select is((select array_agg(id) from auth.sessions where user_id = pg_temp.fx('M')),
  array['00000000-0000-4000-8000-00000000e409'::uuid], '(1) another user''s session is untouched');
create temp table t14_s1 as select pg_temp.state() as s;

-- (4) second call after 'ok' → 'not_required' (2) ------------------------------------------------------------
select is(pg_temp.call(pg_temp.sql_cas(pg_temp.fx('T'), pg_temp.bh('N1'), pg_temp.bh('N2'))), '"not_required"'::jsonb,
  '(4) a second call for T (no longer pending; expected = the stored hash) → ''not_required''');
select is(pg_temp.state(), (select s from pg_temp.t14_s1), '(4) … writes nothing');

-- (3) not pending, expected = its hash → 'not_required' (2) ---------------------------------------------------
select is(pg_temp.call(pg_temp.sql_cas(pg_temp.fx('S'), (select pin_hash from public.auth_pins where user_id = pg_temp.fx('S')),
                                       pg_temp.bh('S1'))), '"not_required"'::jsonb,
  '(3) S without a pending change, expected = S''s stored hash → ''not_required''');
select is(pg_temp.state(), (select s from pg_temp.t14_s1), '(3) … writes nothing');

-- (5) unknown user → 'not_required' (2) --------------------------------------------------------------------
select is(pg_temp.call(pg_temp.sql_cas('00000000-0000-4000-8000-00000000e4ff', pg_temp.bh('TA'), pg_temp.bh('N1'))),
  '"not_required"'::jsonb, '(5) unknown user uuid → ''not_required''');
select is(pg_temp.state(), (select s from pg_temp.t14_s1), '(5) … writes nothing');

select is((select count(*)::int from public.audit_events) - (select n::int from pg_temp.t14_audit0), 1,
  'AC-20: complete_pin_change_checked wrote exactly 1 audit row in this file (the ''ok'' call)');

-- pin_still_current (8) --------------------------------------------------------------------------------------
update public.auth_pins set pin_hash = pg_temp.bh('MP'), must_change_pin = true where user_id = pg_temp.fx('M');
select is(pg_temp.call(pg_temp.sql_current(pg_temp.fx('T'), array[pg_temp.bh('N1')])), 'true'::jsonb,
  'pin_still_current: T after the change with [new hash] → true');
select is(pg_temp.call(pg_temp.sql_current(pg_temp.fx('T'), array[pg_temp.bh('XX')])), 'false'::jsonb,
  'pin_still_current: T with [another hash] → false');
select is(pg_temp.call(pg_temp.sql_current(pg_temp.fx('T'), array[pg_temp.bh('TA'), pg_temp.bh('N1')])), 'true'::jsonb,
  'pin_still_current: T with [old, new] → true (any listed hash)');
select is(pg_temp.call(pg_temp.sql_current(pg_temp.fx('M'), array[pg_temp.bh('MP')])), 'false'::jsonb,
  'pin_still_current: a pending user with [its own stored hash] → false');
select is(pg_temp.call(pg_temp.sql_current('00000000-0000-4000-8000-00000000e4ff', array[pg_temp.bh('N1')])), 'false'::jsonb,
  'pin_still_current: unknown user → false');
select is(pg_temp.call(pg_temp.sql_current(pg_temp.fx('T'), '{}'::text[])), 'false'::jsonb,
  'pin_still_current: empty array → false');
select is(pg_temp.call(pg_temp.sql_current(pg_temp.fx('T'), null)), 'false'::jsonb,
  'pin_still_current: null array → false');
select is(pg_temp.call(pg_temp.sql_current(null, array[pg_temp.bh('N1')])), 'false'::jsonb,
  'pin_still_current: null user → false');

select * from finish();
rollback;
