-- 02 step 33b (A-46 / D-34, owner 3 Dec): an access token is honoured only while its Auth session exists.
-- M5 adds private.session_live() (the JWT's session_id claim is a UUID naming an auth.sessions row of the same
-- user; missing or malformed claim → false) and redefines private.my_center_ids, private.is_platform_admin and
-- private.pin_change_pending to require it, so every 02 policy and my_role_assignments read nothing for a token
-- whose session is gone. A reset and a completed PIN change delete the user's sessions, so a token issued before
-- a reset stays dead after the change (R-A45-3 closed); a session created after the change reads again.
-- Expected red before the build: catalog lines for session_live fail; the dead-session cases read rows; then
-- `function public.complete_pin_change_checked(uuid, text, text) does not exist` (42883) aborts the reset flow.
-- Fixtures: test-utils/isolation_prelude.psql (S staff@A, CA center_admin@A, PA platform_admin); sessions are
-- inserted as auth.sessions(id, user_id) (as 0010); claims are set here explicitly (not pg_temp.as) so the
-- session_id claim can be missing, malformed or another user's. Test numbers +91 90000 008xx only; no new users.
begin;
create extension if not exists pgtap with schema extensions;
select plan(32);

\ir test-utils/isolation_prelude.psql

-- sessions: one live session each for S, CA, PA; d5ff has no row -------------------------------------------
insert into auth.sessions (id, user_id) values
  ('00000000-0000-4000-8000-00000000d501', '00000000-0000-4000-8000-000000000802'),  -- S
  ('00000000-0000-4000-8000-00000000d502', '00000000-0000-4000-8000-000000000803'),  -- CA
  ('00000000-0000-4000-8000-00000000d503', '00000000-0000-4000-8000-000000000804');  -- PA

-- helpers -------------------------------------------------------------------------------------------------
create function pg_temp.sid(p_label text) returns text language sql immutable as $$
  select case p_label when 'S' then '00000000-0000-4000-8000-00000000d501'
                      when 'CA' then '00000000-0000-4000-8000-00000000d502'
                      when 'PA' then '00000000-0000-4000-8000-00000000d503'
                      when 'none' then '00000000-0000-4000-8000-00000000d5ff' end $$;
-- authenticated as persona with the given session_id claim (null = claim absent)
create function pg_temp.as_sid(p_persona text, p_session text) returns void language plpgsql as $$
declare v_claims jsonb := jsonb_build_object('sub', pg_temp.fx(p_persona), 'role', 'authenticated');
begin
  perform set_config('role', 'none', true);
  if p_session is not null then
    v_claims := v_claims || jsonb_build_object('session_id', p_session);
  end if;
  perform set_config('request.jwt.claims', v_claims::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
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
-- every public table / view the current role may read, and which of them return rows (0011 pattern); an error
-- (e.g. a failed uuid cast of a malformed claim) is reported as a value, so "no error, 0 rows" is checked too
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
    begin
      execute format('select count(*) from public.%I', r) into n;
    exception when others then
      v_out := v_out || format('%s: raised %s', r, sqlstate);
      continue;
    end;
    if n > 0 then v_out := v_out || format('%s: %s rows', r, n); end if;
  end loop;
  return v_out;
end $$;
create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE') $$;
create function pg_temp.stable_definer(p_sig text) returns boolean language sql stable as $$
  select coalesce((select p.prosecdef and p.provolatile = 's' and coalesce(p.proconfig @> array['search_path=""'], false)
                     from pg_proc p where p.oid = to_regprocedure(p_sig)), false) $$;

-- catalog (6) ---------------------------------------------------------------------------------------------
select is((select format_type(p.prorettype, null) from pg_proc p where p.oid = to_regprocedure('private.session_live()')),
  'boolean', 'private.session_live() returns boolean');
select ok(pg_temp.stable_definer('private.session_live()'), 'session_live is STABLE, SECURITY DEFINER, search_path ''''');
select ok(coalesce((select not has_function_privilege('authenticated', f, 'EXECUTE')
                           and not has_function_privilege('anon', f, 'EXECUTE')
                           and not pg_temp.public_execute(f)
                      from (select to_regprocedure('private.session_live()') as f) x where f is not null), false),
  'D-24: session_live is not EXECUTE for authenticated, anon or public (called only from definer helpers)');
select ok(pg_temp.stable_definer('private.my_center_ids(public.staff_role[])'),
  'my_center_ids keeps STABLE, SECURITY DEFINER, search_path ''''');
select ok(pg_temp.stable_definer('private.is_platform_admin()'),
  'is_platform_admin keeps STABLE, SECURITY DEFINER, search_path ''''');
select ok(pg_temp.stable_definer('private.pin_change_pending()'),
  'pin_change_pending keeps STABLE, SECURITY DEFINER, search_path ''''');

-- live own session: reads as before (6) ----------------------------------------------------------------------
select pg_temp.as_sid('S', pg_temp.sid('S'));
select pg_temp.check_rows($q$ select id from public.centers $q$, '{A}', 'live session: S reads centers {A}');
select pg_temp.check_rows($q$ select id from public.profiles where id = (select auth.uid()) $q$, '{S}',
  'live session: S reads own profile');
select pg_temp.check_rows($q$ select id from public.my_role_assignments $q$, '{ra:S@A}',
  'live session: S reads my_role_assignments {staff@A}');
select pg_temp.as_sid('CA', pg_temp.sid('CA'));
select pg_temp.check_rows(format('select id from public.profiles where id = %L', pg_temp.fx('S')), '{S}',
  'live session: CA reads S''s profile');
select pg_temp.check_rows(format('select user_id from public.auth_pins where user_id = %L', pg_temp.fx('S')), '{S}',
  'live session: CA reads S''s auth_pins row');
select pg_temp.as_sid('PA', pg_temp.sid('PA'));
select pg_temp.check_rows($q$ select id from public.centers $q$, '{A,B,C}', 'live session: PA reads all centers');
reset role;

-- (1) session id without a row (3) -------------------------------------------------------------------------
select pg_temp.as_sid('S', pg_temp.sid('none'));
select is(pg_temp.nonempty_reads(), '{}'::text[], '(1) S with a session_id that has no auth.sessions row reads nothing');
select pg_temp.as_sid('CA', pg_temp.sid('none'));
select is(pg_temp.nonempty_reads(), '{}'::text[], '(1) CA with a session_id that has no row reads nothing');
select pg_temp.as_sid('PA', pg_temp.sid('none'));
select is(pg_temp.nonempty_reads(), '{}'::text[], '(1) PA with a session_id that has no row reads nothing');
reset role;

-- (2) no session_id claim (3) -----------------------------------------------------------------------------
select pg_temp.as_sid('S', null);
select is(pg_temp.nonempty_reads(), '{}'::text[], '(2) S without a session_id claim reads nothing');
select pg_temp.as_sid('CA', null);
select is(pg_temp.nonempty_reads(), '{}'::text[], '(2) CA without a session_id claim reads nothing');
select pg_temp.as_sid('PA', null);
select is(pg_temp.nonempty_reads(), '{}'::text[], '(2) PA without a session_id claim reads nothing');
reset role;

-- (3) malformed session_id "x": no error, 0 rows (3) ------------------------------------------------------
select pg_temp.as_sid('S', 'x');
select is(pg_temp.nonempty_reads(), '{}'::text[], '(3) S with session_id "x" reads nothing, without an error');
select pg_temp.as_sid('CA', 'x');
select is(pg_temp.nonempty_reads(), '{}'::text[], '(3) CA with session_id "x" reads nothing, without an error');
select pg_temp.as_sid('PA', 'x');
select is(pg_temp.nonempty_reads(), '{}'::text[], '(3) PA with session_id "x" reads nothing, without an error');
reset role;

-- (4) another user's live session id (3) ------------------------------------------------------------------
select pg_temp.as_sid('S', pg_temp.sid('CA'));
select is(pg_temp.nonempty_reads(), '{}'::text[], '(4) S with CA''s live session id reads nothing');
select pg_temp.as_sid('CA', pg_temp.sid('S'));
select is(pg_temp.nonempty_reads(), '{}'::text[], '(4) CA with S''s live session id reads nothing');
select pg_temp.as_sid('PA', pg_temp.sid('S'));
select is(pg_temp.nonempty_reads(), '{}'::text[], '(4) PA with S''s live session id reads nothing');
reset role;

-- reset flow: X issued before the reset stays dead after the change; Z (minted while pending) is deleted;
-- Y (after the change) reads (8) -------------------------------------------------------------------------------
select is(pg_temp.call(format('select public.admin_reset_pin(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, %L::text, %L::text)',
                              pg_temp.fx('CA'), '00000000-0000-4000-8000-00000000f501',
                              encode(sha256(convert_to('e2e-t15-request-1', 'UTF8')), 'hex'),
                              pg_temp.fx('A'), pg_temp.fx('S'), pg_temp.bh('S0'), 'E2E forgot PIN')),
  jsonb_build_object('ok', true, 'userId', pg_temp.fx('S')), 'reset flow: CA resets S at A → ok');
select pg_temp.as_sid('S', pg_temp.sid('S'));  -- X: the token S held before the reset
select is(pg_temp.nonempty_reads(), '{}'::text[], 'reset flow: after the reset, S''s session X reads nothing');
reset role;
insert into auth.sessions (id, user_id) values ('00000000-0000-4000-8000-00000000d5a1', '00000000-0000-4000-8000-000000000802');  -- Z
select is(pg_temp.call(format('select to_jsonb(public.complete_pin_change_checked(%L::uuid, %L::text, %L::text))',
                              pg_temp.fx('S'), pg_temp.bh('S0'), pg_temp.bh('S1'))), '"ok"'::jsonb,
  'reset flow: S completes the change (expected = the temporary hash) → ''ok''');
select pg_temp.as_sid('S', pg_temp.sid('S'));
select is(pg_temp.nonempty_reads(), '{}'::text[],
  'reset flow (R-A45-3 closed): after the change, session X from before the reset still reads nothing');
select pg_temp.as_sid('S', '00000000-0000-4000-8000-00000000d5a1');
select is(pg_temp.nonempty_reads(), '{}'::text[], 'reset flow: session Z, created while the change was pending, reads nothing after it');
reset role;
select is((select count(*)::int from auth.sessions where id = '00000000-0000-4000-8000-00000000d5a1'), 0,
  'reset flow: session Z was deleted by the completed change');
insert into auth.sessions (id, user_id) values ('00000000-0000-4000-8000-00000000d5b1', '00000000-0000-4000-8000-000000000802');  -- Y
select pg_temp.as_sid('S', '00000000-0000-4000-8000-00000000d5b1');
select pg_temp.check_rows($q$ select id from public.centers $q$, '{A}',
  'reset flow: session Y, created after the change (a new sign-in), reads centers {A}');
select pg_temp.check_rows($q$ select id from public.my_role_assignments $q$, '{ra:S@A}',
  'reset flow: … and my_role_assignments {staff@A}');
reset role;

select * from finish();
rollback;
