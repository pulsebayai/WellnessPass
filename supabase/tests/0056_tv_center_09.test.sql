-- 09 step S2 (09-M1 20261221000001_tv_center; AC-1, AC-2, AC-3; D-60 amended, owner O-4 (a) 21 Dec).
-- Spec: "Data model changes" (exact migration text), "Grants summary after 09-M1", Test strategy §1 rows AC-1..AC-3;
-- plan.md S2 "tests first".
--   AC-1 catalog: public.tv_center(text) is exactly one overload named tv_center in public; language sql, STABLE,
--     SECURITY DEFINER, proconfig exactly {search_path=""}, returns text, not set-returning, argument names
--     {p_center_slug}; EXECUTE anon + service_role only (none for PUBLIC, authenticated). Body pin: prosrc,
--     trimmed of leading and trailing whitespace (newlines included), equals exactly the spec body, so the function reads only centers.name/slug/is_active.
--   AC-2: the public SECURITY DEFINER functions with anon EXECUTE (extension members excluded) are exactly
--     {public.tv_board(text), public.tv_center(text), public.tv_settings()} (sorted collate "C" array equality);
--     the same set is pinned in 0009 and 0055 (owner-approved value swaps); this file repeats it with its own line.
--   AC-3 as anon (set role anon + request.jwt.claims {"role":"anon"}): active center A → its name; inactive center B
--     → null; unknown valid slug, null, '', 'BAD_', a 200-character string → null, never an error; A deactivated in
--     this transaction → null; reactivated → the name again; renamed → the new name. authenticated → 42501.
-- Fixtures: two throwaway centers created here (no person rows, no phone, no wallet): "E2E TV Center A"
-- (slug e2e-tvc09-a, active) and "E2E TV Center B" (slug e2e-tvc09-b, inactive). In-transaction, rolled back.
-- No case aborts the file: catalog lines go through to_regprocedure (missing → 'missing'), every call through
-- pg_temp.q56, which turns any error into {"raised": sqlstate}, so a missing function is one not-ok line per call.
-- Red before 09-M1 (CI db): the AC-1 catalog, EXECUTE and body lines (missing), the AC-2 line (2 of 3), every anon
-- call line (have {"raised": "42883"}), the authenticated line (want 42501, have 42883). Guard (ok before and after):
-- the fixture line.
begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

-- fixtures (as owner) -----------------------------------------------------------------------------------------------
insert into public.centers (id, slug, name, location, timezone, is_active) values
  ('00000000-0000-4000-9056-000000000001', 'e2e-tvc09-a', 'E2E TV Center A', null, 'Asia/Kolkata', true),
  ('00000000-0000-4000-9056-000000000002', 'e2e-tvc09-b', 'E2E TV Center B', null, 'Asia/Kolkata', false);

-- helpers -----------------------------------------------------------------------------------------------------------
-- q56: one statement returning one value, run as a role ('anon' or 'authenticated' with matching claims), then back to
-- the owner; {"v": value} on success (value may be null), {"raised": sqlstate} on any error
create function pg_temp.q56(p_role text, p_sql text) returns jsonb language plpgsql as $$
declare v text; r jsonb;
begin
  perform set_config('request.jwt.claims', json_build_object('role', p_role)::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql into v;
    r := jsonb_build_object('v', v);
  exception when others then
    r := jsonb_build_object('raised', sqlstate);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;

-- EXECUTE grantees among PUBLIC, anon, authenticated, service_role ('missing' if the function does not exist)
create function pg_temp.exec56(p_sig text) returns text language sql stable as $$
  select case when to_regprocedure(p_sig) is null then 'missing'
              else coalesce((
                select string_agg(g, ',' order by g collate "C")
                  from (select distinct case when x.grantee = 0 then 'PUBLIC' else r.rolname::text end as g
                          from pg_proc p
                         cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                          left join pg_roles r on r.oid = x.grantee
                         where p.oid = to_regprocedure(p_sig) and x.privilege_type = 'EXECUTE'
                           and (x.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))) q), '')
         end $$;

-- guard (1) ---------------------------------------------------------------------------------------------------------
select is((select string_agg(format('%s:%s:%s', c.slug, c.name, c.is_active::text), ',' order by c.slug)
             from public.centers c where c.slug in ('e2e-tvc09-a', 'e2e-tvc09-b')),
          'e2e-tvc09-a:E2E TV Center A:true,e2e-tvc09-b:E2E TV Center B:false',
          '0056 guard: fixture centers A (active) and B (inactive) exist in this transaction');

-- AC-1 catalog (5) --------------------------------------------------------------------------------------------------
select is((select count(*)::int from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname = 'tv_center'),
          1, '0056 AC-1: exactly one function named tv_center in public');
select is(coalesce((select format('lang=%s volatile=%s definer=%s config=%s returns=%s retset=%s argnames=%s',
                                  l.lanname, p.provolatile, p.prosecdef::text, p.proconfig::text,
                                  p.prorettype::regtype::text, p.proretset::text, p.proargnames::text)
                      from pg_proc p join pg_language l on l.oid = p.prolang
                     where p.oid = to_regprocedure('public.tv_center(text)')), 'missing'),
          'lang=sql volatile=s definer=true config={"search_path=\"\""} returns=text retset=false argnames={p_center_slug}',
          '0056 AC-1: public.tv_center(text): language sql, STABLE, SECURITY DEFINER, search_path '''', returns text, not set-returning, argument names {p_center_slug}');
select is(pg_temp.exec56('public.tv_center(text)'), 'anon,service_role',
          '0056 AC-1: EXECUTE on public.tv_center(text) for anon and service_role only (none for PUBLIC, authenticated)');
select is(coalesce((select btrim(p.prosrc, E' \n\t\r') from pg_proc p
                     where p.oid = to_regprocedure('public.tv_center(text)')), 'missing'),
          'select c.name from public.centers c where c.slug = p_center_slug and c.is_active',
          '0056 AC-1/AC-3: tv_center body (trimmed at both ends only) equals the spec text: reads centers.name/slug/is_active only');
select is((select count(*)::int from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname like 'tv\_%'),
          3, '0056 AC-4 aid: public functions named tv_* = 3 (tv_board, tv_center, tv_settings)');

-- AC-2 anon definer set (1) -----------------------------------------------------------------------------------------
select is(
  (select coalesce(array_agg(f.sig order by f.sig collate "C"), '{}')
     from (select format('public.%s(%s)', p.proname, oidvectortypes(p.proargtypes)) as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prosecdef
              and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
              and has_function_privilege('anon', p.oid, 'EXECUTE')) f),
  array['public.tv_board(text)', 'public.tv_center(text)', 'public.tv_settings()']::text[],
  '0056 AC-2: public definers with anon EXECUTE = exactly {public.tv_board(text), public.tv_center(text), public.tv_settings()} (09, D-60 amended)');

-- AC-3 behaviour as anon (14) ---------------------------------------------------------------------------------------
select is(pg_temp.q56('anon', $q$ select public.tv_center('e2e-tvc09-a') $q$), '{"v": "E2E TV Center A"}'::jsonb,
          '0056 AC-3: anon tv_center(active A) → its name');
select is(pg_temp.q56('anon', $q$ select public.tv_center('e2e-tvc09-b') $q$), '{"v": null}'::jsonb,
          '0056 AC-3: anon tv_center(inactive B) → null');
select is(pg_temp.q56('anon', $q$ select public.tv_center('e2e-tvc09-unknown') $q$), '{"v": null}'::jsonb,
          '0056 AC-3: anon tv_center(unknown valid slug) → null');
select is(pg_temp.q56('anon', $q$ select public.tv_center(null) $q$), '{"v": null}'::jsonb,
          '0056 AC-3: anon tv_center(null) → null, no error');
select is(pg_temp.q56('anon', $q$ select public.tv_center('') $q$), '{"v": null}'::jsonb,
          '0056 AC-3: anon tv_center('''') → null, no error');
select is(pg_temp.q56('anon', $q$ select public.tv_center('BAD_') $q$), '{"v": null}'::jsonb,
          '0056 AC-3: anon tv_center(''BAD_'') → null, no error');
select is(pg_temp.q56('anon', $q$ select public.tv_center(repeat('a', 200)) $q$), '{"v": null}'::jsonb,
          '0056 AC-3: anon tv_center(200-character string) → null, no error');

-- deactivate A (as owner, in this transaction)
update public.centers set is_active = false where id = '00000000-0000-4000-9056-000000000001';
select is(pg_temp.q56('anon', $q$ select public.tv_center('e2e-tvc09-a') $q$), '{"v": null}'::jsonb,
          '0056 AC-3: anon tv_center(A) after A is deactivated → null');

-- reactivate A
update public.centers set is_active = true where id = '00000000-0000-4000-9056-000000000001';
select is(pg_temp.q56('anon', $q$ select public.tv_center('e2e-tvc09-a') $q$), '{"v": "E2E TV Center A"}'::jsonb,
          '0056 AC-3: anon tv_center(A) after reactivation → its name again');

-- rename A
update public.centers set name = 'E2E TV Center A Renamed' where id = '00000000-0000-4000-9056-000000000001';
select is(pg_temp.q56('anon', $q$ select public.tv_center('e2e-tvc09-a') $q$), '{"v": "E2E TV Center A Renamed"}'::jsonb,
          '0056 AC-3: anon tv_center(A) after a rename → the new name');

-- B reactivated: the name appears (the active flag is the whole rule)
update public.centers set is_active = true where id = '00000000-0000-4000-9056-000000000002';
select is(pg_temp.q56('anon', $q$ select public.tv_center('e2e-tvc09-b') $q$), '{"v": "E2E TV Center B"}'::jsonb,
          '0056 AC-3: anon tv_center(B) after B is activated → its name');

-- anon still reads no table directly (guard for the definer being the only path)
select is(pg_temp.q56('anon', $q$ select name from public.centers where slug = 'e2e-tvc09-a' $q$), '{"raised": "42501"}'::jsonb,
          '0056 AC-3: anon SELECT on public.centers → 42501 (the name is readable only through tv_center)');

-- authenticated holds no EXECUTE
select is(pg_temp.q56('authenticated', $q$ select public.tv_center('e2e-tvc09-a') $q$), '{"raised": "42501"}'::jsonb,
          '0056 AC-3: authenticated tv_center → 42501 (no EXECUTE)');

-- service_role may call it (grants summary)
select is(pg_temp.q56('service_role', $q$ select public.tv_center('e2e-tvc09-a') $q$), '{"v": "E2E TV Center A Renamed"}'::jsonb,
          '0056 grants: service_role tv_center(A) → its name');

select * from finish();
rollback;
