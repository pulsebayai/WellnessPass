-- 06 step 2 (06-M1 TV anon read path; AC-1, AC-2; D-60). Spec: "Data model changes" (20261211000002_tv_anon_read.sql),
-- "Grants summary after 06-M1", Test strategy §2 (0040) and plan.md step 2 "Tests first" + architect review A-4.
--   AC-1 grants: public.tv_settings() exists with returns integer, no arguments, language sql, STABLE, SECURITY
--     DEFINER, proconfig exactly {search_path=""}; EXECUTE anon + service_role, none for PUBLIC/authenticated; the same
--     EXECUTE set on public.tv_board(text). "No new sequence" is proven by the verifier's byte-diff of M1 (Test
--     strategy §2); no line here pins the sequence list.
--   AC-1 anon catalog sweep (A-4 (a)–(f)): in schemas public + private, extension members excluded (pg_depend 'e'):
--     (a) has_table_privilege for exactly SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on relkind
--         r, p, v, m, f; has_sequence_privilege USAGE/SELECT/UPDATE on relkind S; indexes and composite types skipped;
--     (b) has_column_privilege SELECT/INSERT/UPDATE/REFERENCES on columns attnum > 0 and not attisdropped;
--     (d) non-vacuity: ≥ 24 relations (16 tables + 8 views) and ≥ 1 sequence swept in public;
--     (e) no MAINTAIN in any test line: one non-gating diag() lists relations where anon holds MAINTAIN (architect O-B);
--     (f) local-stack ACLs only (hosted default privileges: nightly (a) drift).
--     The sweep is a regression guard, ok before and after M1 (M1 changes no relation privilege). If it is not ok on
--     the red run, that is a pre-06 finding for the architect (spec AC-1 note), never a builder fix.
--   AC-2 as anon: tv_board('e2e-iso3-a') = the owner's result for the same call (row-array equality, guard: the owner
--     sees ≥ 1 row); unknown, 'BAD_', 10 KB, 'e2e-iso3-%' and inactive 'e2e-iso3-c' → 0 rows, no error; tv_settings()
--     = 2000, then 3000 after an owner UPDATE in this transaction (0039 way); anon SELECT on platform_settings,
--     staff_queue, staff_unserved_visits, visits, orders, centers → 42501 (guards); every authenticated persona
--     calling tv_settings() → 42501.
-- Fixtures: test-utils/isolation_prelude_05.psql + pg_temp.seed05() (+91 90000 030xx, in-transaction, rolled back).
-- Anon = pg_temp.as05('anon'): set role anon + request.jwt.claims {"role":"anon"}. Tests never touch fixture wallets.
-- No case aborts the file: every call goes through pg_temp.q05 / check_refused05 (null-safe) or to_regprocedure, so
-- a missing function is one not-ok line.
-- Red before 06-M1 (CI db): the two tv_settings AC-1 lines (function missing: have NULL / false); the tv_board EXECUTE
-- line (anon false); anon tv_board(A) = owner and the 5 zero-row lines (have `42501 permission denied for function
-- tv_board`); anon tv_settings() 2000 / 3000 (have `42883 function public.tv_settings() does not exist`); the 11
-- persona lines (want 42501, got 42883). Guards, ok before and after M1: the 3 sweep lines, its non-vacuity line, the
-- owner guard, the 6 anon SELECT lines.
-- 11 E-7 (A4; spec AC-21, O-1 (a), D-9 (a)): one line appended — as anon, tv_board('e2e-iso3-a') with a shake served
--   now is the same with platform_settings.tv_served_linger_s = 600 and = 0, and holds no served row (the linger no
--   longer reaches the board; the column, its grant and the platform.settings body stay). Built inside a rolled-back
--   block as the owner: pending orders_state_consistent events fired, orders_before_update disabled, the constraint
--   deferred again, SM's queued shake at A written as served (preparing/ready/served times now, no owner).
--   Red before 11-M2 Part 5 (A4, CI db): have 'same=false served_on_board=true' (the 05 body shows the shake at 600).
begin;
create extension if not exists pgtap with schema extensions;
select plan(34);

\ir test-utils/isolation_prelude_05.psql

-- data (as owner; H-4: seed05 forces every deferred check once and defers again)
select pg_temp.seed05();

-- helpers ---------------------------------------------------------------------------------------------------------
create function pg_temp.public_execute(p_fn oid) returns boolean language sql stable as $$
  select exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = p_fn),
                                                    acldefault('f', (select proowner from pg_proc where oid = p_fn)))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE')
$$;

-- q40: pg_temp.q05(sql) as a persona ('owner', 'anon', or a prelude persona), then back to the owner
create function pg_temp.q40(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.q05(p_sql);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- refused40: pg_temp.check_refused05(sql, {42501}) as a persona, then back to the owner
create function pg_temp.refused40(p_persona text, p_sql text, p_desc text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.check_refused05(p_sql, array['42501'], p_desc);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- the board of a slug as one text value: every row (all columns + ordinality) in result order; '{}' for 0 rows
create function pg_temp.board40_sql(p_slug text) returns text language sql immutable as $$
  select format($q$ select coalesce(array_agg(row(t.*)::text order by t.ordinality)::text, '{}')
                      from public.tv_board(%L::text) with ordinality as t $q$, p_slug)
$$;

-- the relations swept (A-4 (a), (c)): public + private, relkind r/p/v/m/f, extension members excluded
create function pg_temp.swept40(p_kinds "char"[]) returns setof oid language sql stable as $$
  select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'private') and c.relkind = any (p_kinds)
     and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid
                                               and d.deptype = 'e')
$$;

-- AC-1 grants and attributes (3) -----------------------------------------------------------------------------------
select is(
  (select format('returns=%s setof=%s nargs=%s lang=%s volatility=%s secdef=%s proconfig_exact=%s',
                 format_type(p.prorettype, null), p.proretset::text, p.pronargs::text, l.lanname, p.provolatile::text,
                 p.prosecdef::text, coalesce(p.proconfig = array['search_path=""'], false)::text)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('public.tv_settings()')),
  'returns=integer setof=false nargs=0 lang=sql volatility=s secdef=true proconfig_exact=true',
  'AC-1 tv_settings(): exists; returns integer, no arguments, language sql, STABLE, SECURITY DEFINER, search_path ''''');
select ok(
  coalesce(to_regprocedure('public.tv_settings()') is not null
    and has_function_privilege('anon', to_regprocedure('public.tv_settings()'), 'EXECUTE')
    and has_function_privilege('service_role', to_regprocedure('public.tv_settings()'), 'EXECUTE')
    and not pg_temp.public_execute(to_regprocedure('public.tv_settings()'))
    and not has_function_privilege('authenticated', to_regprocedure('public.tv_settings()'), 'EXECUTE'), false),
  'AC-1 tv_settings(): EXECUTE anon and service_role; none for PUBLIC, authenticated');
select ok(
  coalesce(to_regprocedure('public.tv_board(text)') is not null
    and has_function_privilege('anon', to_regprocedure('public.tv_board(text)'), 'EXECUTE')
    and has_function_privilege('service_role', to_regprocedure('public.tv_board(text)'), 'EXECUTE')
    and not pg_temp.public_execute(to_regprocedure('public.tv_board(text)'))
    and not has_function_privilege('authenticated', to_regprocedure('public.tv_board(text)'), 'EXECUTE'), false),
  'AC-1 tv_board(text): EXECUTE anon and service_role; none for PUBLIC, authenticated');

-- AC-1 anon catalog sweep (4; guards, ok before and after M1) --------------------------------------------------------
select is(
  array(select format('%s:%s', c.oid::regclass::text, p.priv)
          from pg_class c
          cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p(priv)
         where c.oid in (select pg_temp.swept40(array['r', 'p', 'v', 'm', 'f']::"char"[]))
           and has_table_privilege('anon', c.oid, p.priv)
         order by 1),
  '{}'::text[],
  'AC-1 anon sweep: no SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on any relation (r,p,v,m,f) in public, private');
select is(
  array(select format('%s.%s:%s', c.oid::regclass::text, a.attname, p.priv)
          from pg_class c
          join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
          cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) as p(priv)
         where c.oid in (select pg_temp.swept40(array['r', 'p', 'v', 'm', 'f']::"char"[]))
           and has_column_privilege('anon', c.oid, a.attnum, p.priv)
         order by 1),
  '{}'::text[],
  'AC-1 anon sweep: no column privilege on any live column (attnum > 0, not dropped)');
select is(
  array(select format('%s:%s', c.oid::regclass::text, p.priv)
          from pg_class c
          cross join unnest(array['USAGE', 'SELECT', 'UPDATE']) as p(priv)
         where c.oid in (select pg_temp.swept40(array['S']::"char"[]))
           and has_sequence_privilege('anon', c.oid, p.priv)
         order by 1),
  '{}'::text[],
  'AC-1 anon sweep: no USAGE/SELECT/UPDATE on any sequence');
select ok(
  (select count(*) from pg_class c
    where c.oid in (select pg_temp.swept40(array['r', 'p', 'v', 'm', 'f']::"char"[]))
      and c.relnamespace = 'public'::regnamespace) >= 24
  and (select count(*) from pg_class c
        where c.oid in (select pg_temp.swept40(array['S']::"char"[]))
          and c.relnamespace = 'public'::regnamespace) >= 1,
  'AC-1 anon sweep non-vacuity: ≥ 24 relations and ≥ 1 sequence swept in public');
select diag(format('anon sweep counts in public: relations=%s sequences=%s',
  (select count(*) from pg_class c where c.oid in (select pg_temp.swept40(array['r', 'p', 'v', 'm', 'f']::"char"[]))
                                    and c.relnamespace = 'public'::regnamespace),
  (select count(*) from pg_class c where c.oid in (select pg_temp.swept40(array['S']::"char"[]))
                                    and c.relnamespace = 'public'::regnamespace)));

-- A-4 (e), information only (architect O-B; never a test line): relations where anon holds PG 17 MAINTAIN
create function pg_temp.maintain40() returns text language plpgsql as $$
declare v text;
begin
  select coalesce(string_agg(c.oid::regclass::text, ', ' order by c.oid::regclass::text), '(none)') into v
    from pg_class c
   where c.oid in (select pg_temp.swept40(array['r', 'p', 'v', 'm', 'f']::"char"[]))
     and has_table_privilege('anon', c.oid, 'MAINTAIN');
  return v;
exception when others then
  return format('(not checkable: %s %s)', sqlstate, sqlerrm);
end $$;
select diag('information only (architect O-B, not gating): anon holds MAINTAIN on: ' || pg_temp.maintain40());

-- AC-2 owner guard (1; ok before and after M1) ----------------------------------------------------------------------
select is(
  pg_temp.q40('owner', $q$
    select format('a_rows_ge1=%s c_inactive=%s c_open_today_ge1=%s',
                  (select count(*) >= 1 from public.tv_board('e2e-iso3-a'::text))::text,
                  (select not c.is_active from public.centers c where c.slug = 'e2e-iso3-c')::text,
                  (select count(*) >= 1
                     from public.orders o
                     join public.visits v on v.id = o.visit_id
                     join public.centers c on c.id = v.center_id
                    where c.slug = 'e2e-iso3-c' and v.service_day = private.service_day(c.timezone, now())
                      and v.status <> 'cancelled' and o.state in ('queued', 'preparing', 'served'))::text) $q$),
  'a_rows_ge1=true c_inactive=true c_open_today_ge1=true',
  'AC-2 guard (owner): tv_board(''e2e-iso3-a'') ≥ 1 row; inactive C has an open order today');

-- AC-2 anon tv_board (6) --------------------------------------------------------------------------------------------
select is(
  pg_temp.q40('anon', pg_temp.board40_sql('e2e-iso3-a')),
  pg_temp.q40('owner', pg_temp.board40_sql('e2e-iso3-a')),
  'AC-2 anon tv_board(''e2e-iso3-a'') = owner result (rows in order)');
select is(pg_temp.q40('anon', format('select count(*)::text from public.tv_board(%L::text)', x.slug)), '0',
          format('AC-2 anon tv_board(%s) → 0 rows, no error', x.label))
  from (values (1, 'zz-none-06',        '''zz-none-06'' (unknown)'),
               (2, 'BAD_',              '''BAD_'' (malformed)'),
               (3, repeat('a', 10240),  'a 10 KB string'),
               (4, 'e2e-iso3-%',        '''e2e-iso3-%'' (pattern)'),
               (5, 'e2e-iso3-c',        '''e2e-iso3-c'' (inactive C)')) as x(i, slug, label)
 order by x.i;

-- AC-2 anon tv_settings (2) -----------------------------------------------------------------------------------------
select is(pg_temp.q40('anon', 'select public.tv_settings()::text'), '2000',
  'AC-2 anon tv_settings() = 2000');
select diag('owner UPDATE platform_settings set tv_poll_interval_ms = 3000 (rows): '
  || pg_temp.q40('owner', $q$ with u as (update public.platform_settings set tv_poll_interval_ms = 3000 returning 1)
                             select count(*)::text from u $q$));
select is(pg_temp.q40('anon', 'select public.tv_settings()::text'), '3000',
  'AC-2 anon tv_settings() = 3000 after an owner update in this transaction');

-- AC-2 anon SELECT on the six relations → 42501 (6; guards, ok before and after M1) ----------------------------------
select pg_temp.refused40('anon', format('select 1 from public.%I limit 1', x.rel),
                         format('AC-2 anon SELECT %s → 42501', x.rel))
  from (values (1, 'platform_settings'), (2, 'staff_queue'), (3, 'staff_unserved_visits'), (4, 'visits'),
               (5, 'orders'), (6, 'centers')) as x(i, rel)
 order by x.i;

-- tv_settings() as every authenticated persona → 42501 (11) ---------------------------------------------------------
select pg_temp.refused40(p.persona, 'select public.tv_settings()', format('tv_settings: %s → 42501', p.persona))
  from pg_temp.iso_personas_05 p
 where p.persona not in ('anon', 'service_role')
 order by p.ord;

-- 11 E-7 (1): the served linger has no effect on the board ----------------------------------------------------------
create function pg_temp.linger40() returns text language plpgsql as $$
declare v600 text; v0 text; v text;
begin
  begin
    set constraints public.orders_state_consistent immediate;
    alter table public.orders disable trigger orders_before_update;
    set constraints public.orders_state_consistent deferred;
    update public.orders
       set state = 'served', preparing_at = now(), ready_at = now(), served_at = now(), state_changed_at = now()
     where id = pg_temp.fx('o5:SM@A:now:shake');
    update public.platform_settings set tv_served_linger_s = 600;
    v600 := pg_temp.q40('anon', pg_temp.board40_sql('e2e-iso3-a'));
    update public.platform_settings set tv_served_linger_s = 0;
    v0 := pg_temp.q40('anon', pg_temp.board40_sql('e2e-iso3-a'));
    v := format('same=%s served_on_board=%s', (v600 = v0)::text, (v600 ~ ',served,' or v0 ~ ',served,')::text);
    raise exception 'linger40 rollback' using errcode = 'WP040';
  exception
    when sqlstate 'WP040' then null;
    when others then v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
select is(pg_temp.linger40(), 'same=true served_on_board=false',
  '11 AC-21 (E-7): anon tv_board(''e2e-iso3-a'') with a shake served now is the same at tv_served_linger_s 600 and 0, with no served row');

select * from finish();
rollback;
