-- 10 step S2 (10-M1 20261222000001_shake_ice_kind; AC-1; D-68 proposed, owner Q-1 (a) 22 Dec).
-- Spec: "Data model changes" M1 (exact migration text), AC-1, Test strategy §1 row "AC-1 enum"; plan.md S2 "tests first".
--   AC-1: enum_range(null::public.menu_item_kind) = {tea_flavor,tea_temperature,shake,shake_ice} (enum order; the
--     spec's AC-1 pins the label list, menu_item_kind is 10's own type change); USAGE on the type unchanged:
--     authenticated and service_role hold it (presence by role name, rule T-1; the type's PUBLIC default ACL is
--     untouched by M1 and not pinned here). M1 is its own migration version: 20261222000001 is recorded in
--     supabase_migrations.schema_migrations, so the value is committed before M2 (20261222000002) uses it.
-- AC-2..AC-5 (orders ice columns, shape, kind, frozen) are appended to this file in S3.
-- No case aborts the file: the enum read goes through to_regtype, the migration-history read through dynamic SQL
-- guarded by to_regclass (missing table → 'no migration table').
-- Red before 10-M1 (CI db): the enum line (have {tea_flavor,tea_temperature,shake}) and the version line (have
-- 'absent'). Guard (ok before and after): the USAGE line.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

-- helpers -----------------------------------------------------------------------------------------------------------
-- 'present' / 'absent' for a migration version in the CLI's history table ('no migration table' if it is missing)
create function pg_temp.mig57(p_version text) returns text language plpgsql stable as $$
declare n integer;
begin
  if to_regclass('supabase_migrations.schema_migrations') is null then
    return 'no migration table';
  end if;
  execute 'select count(*)::int from supabase_migrations.schema_migrations where version = $1' into n using p_version;
  return case when n > 0 then 'present' else 'absent' end;
end $$;

-- AC-1 enum (1) -----------------------------------------------------------------------------------------------------
select is(
  case when to_regtype('public.menu_item_kind') is null then 'missing'
       else (select array_agg(e.enumlabel::text order by e.enumsortorder)::text
               from pg_enum e where e.enumtypid = to_regtype('public.menu_item_kind')) end,
  '{tea_flavor,tea_temperature,shake,shake_ice}',
  '0057: menu_item_kind labels in enum order = tea_flavor, tea_temperature, shake, shake_ice');

-- AC-1 USAGE unchanged (1) ------------------------------------------------------------------------------------------
select is(
  case when to_regtype('public.menu_item_kind') is null then 'missing'
       else format('authenticated=%s service_role=%s',
                   has_type_privilege('authenticated', to_regtype('public.menu_item_kind'), 'USAGE')::text,
                   has_type_privilege('service_role', to_regtype('public.menu_item_kind'), 'USAGE')::text) end,
  'authenticated=true service_role=true',
  '0057: menu_item_kind USAGE for authenticated and service_role (unchanged by M1)');

-- AC-1 own migration version (1) ------------------------------------------------------------------------------------
select is(pg_temp.mig57('20261222000001'), 'present',
  '0057: M1 is its own migration version 20261222000001 (shake_ice committed before M2 uses it)');

select * from finish();
rollback;
