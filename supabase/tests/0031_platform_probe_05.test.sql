-- 05 platform probe (spec Test strategy §4, Risks 3; plan A1, A13). Built up across steps:
--   part 1 (A1, this part): is pg_cron usable on this stack? Expected GREEN on arrival: it checks the platform, not
--     our code (P-13). (1) pg_available_extensions lists pg_cron; (2) shared_preload_libraries contains pg_cron, read
--     via pg_settings — 42501 or no visible/empty value → skip with a diag line, not a failure (tester A-12,
--     architect N-1); (3)–(6) as postgres: create extension if not exists pg_cron with schema pg_catalog,
--     cron.schedule('wp-probe', '*/15 * * * *', 'select 1'), cron.alter_job(<id>, active := false),
--     cron.unschedule('wp-probe') → lives_ok. (3)–(6) are the availability proof: pg_cron refuses to load unless
--     preloaded (architect N-1).
--   part 2 (A13): wp-close-stale-visits in cron.job (name, schedule, command, username; guarded, see below).
-- Runs as the migration owner (postgres, the `supabase test db` connection role) throughout. No fixture rows.
-- Everything (the extension and the probe job included) is rolled back at the end, so no later file sees it.
-- Red on any case → `Blocked - needs architect` (plan A1): 'permission denied' (42501) = role issue (A-12);
-- 'not available' / 'must be loaded via shared_preload_libraries' = pg_cron unavailable (M3 dropped, I-2).
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

-- part 1 (A1): pg_cron availability --------------------------------------------------------------------------
-- (1) the package is installed on the image
select ok(exists(select 1 from pg_available_extensions where name = 'pg_cron'),
  'pg_available_extensions lists pg_cron');
select diag('pg_cron available: default_version=' || coalesce(default_version, '<null>')
  || ' installed_version=' || coalesce(installed_version, '<null>'))
  from pg_available_extensions where name = 'pg_cron';

-- (2) preloaded. pg_settings hides superuser-only settings from roles without pg_read_all_settings (no row → null);
-- the exception handler turns a 42501 into null as well. Null or empty → skip (recorded, not a failure).
create function pg_temp.preload_libs() returns text language plpgsql stable as $$
begin
  return (select setting from pg_settings where name = 'shared_preload_libraries');
exception when insufficient_privilege then
  return null;
end $$;
select diag('shared_preload_libraries as ' || current_user || ': '
  || coalesce(nullif(pg_temp.preload_libs(), ''), '<not readable or empty>'));
select case
  when coalesce(pg_temp.preload_libs(), '') = '' then
    skip('shared_preload_libraries not readable as ' || current_user
      || ' (42501, hidden or empty); recorded per architect N-1, cases 3–6 are the availability proof', 1)
  else
    ok('pg_cron' = any(string_to_array(replace(replace(pg_temp.preload_libs(), ' ', ''), '"', ''), ',')),
      'shared_preload_libraries contains pg_cron')
end;

-- (3)–(6) as postgres: create, schedule, deactivate, unschedule (all rolled back)
select lives_ok($$create extension if not exists pg_cron with schema pg_catalog$$,
  'as postgres: create extension if not exists pg_cron with schema pg_catalog');
create temp table probe_job (jobid bigint) on commit drop;
select lives_ok($$insert into probe_job select cron.schedule('wp-probe', '*/15 * * * *', 'select 1')$$,
  'as postgres: cron.schedule(''wp-probe'', ''*/15 * * * *'', ''select 1'')');
select lives_ok($$select cron.alter_job((select jobid from probe_job), active := false)$$,
  'as postgres: cron.alter_job(<wp-probe id>, active := false)');
select lives_ok($$select cron.unschedule('wp-probe')$$,
  'as postgres: cron.unschedule(''wp-probe'')');

-- part 2 (A13): the wp-close-stale-visits job in cron.job (spec AC-15, M3; architect N-10; tester A-5) -----------
-- One line: name (exactly one row), schedule '*/15 * * * *', command 'select private.close_stale_visits()',
-- username postgres. `active` is NOT asserted (A12 switches wp-* jobs off on every CI stack; asserted true only on
-- hosted dev by the nightly, A19/A21(g)); it is printed as a diag line only. A username other than postgres →
-- `Blocked - needs architect`, never loosened (N-10). Guarded by to_regclass('cron.job') and read with dynamic SQL,
-- so a missing cron schema is one not-ok line, never a file abort. (Part 1 above created the extension in this
-- transaction if M3 had not, so cron.job exists either way on a pg_cron stack.)
-- Red before A13 (A12 built; CI db): 'rows=0 schedule=<none> command=<none> username=<none>'.
create function pg_temp.job31() returns text language plpgsql as $$
declare v text;
begin
  if to_regclass('cron.job') is null then
    return '<cron.job missing>';
  end if;
  execute $q$
    select format('rows=%s schedule=%s command=%s username=%s', count(*),
                  coalesce(string_agg(j.schedule, '|'), '<none>'), coalesce(string_agg(j.command, '|'), '<none>'),
                  coalesce(string_agg(j.username::text, '|'), '<none>'))
      from cron.job j where j.jobname = 'wp-close-stale-visits' $q$ into v;
  return v;
end $$;
create function pg_temp.job31_active() returns text language plpgsql as $$
declare v text;
begin
  if to_regclass('cron.job') is null then
    return '<cron.job missing>';
  end if;
  execute $q$ select coalesce(string_agg(j.active::text, '|'), '<none>') from cron.job j
               where j.jobname = 'wp-close-stale-visits' $q$ into v;
  return v;
end $$;
select diag('wp-close-stale-visits active (not asserted in CI; A12 switches it off): ' || pg_temp.job31_active());
select is(pg_temp.job31(),
  'rows=1 schedule=*/15 * * * * command=select private.close_stale_visits() username=postgres',
  'AC-15 cron.job has exactly one wp-close-stale-visits: schedule */15 * * * *, command select private.close_stale_visits(), username postgres');

select * from finish();
rollback;
