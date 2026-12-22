-- 11 step A2 (11-M1 20261224000001_order_ready_state; spec "Data model changes" M1, FR-1; plan.md A2, N-1, T-1).
-- Part 1 (A2): the order_state enum gains 'ready' after 'preparing'; USAGE on the type unchanged; M1 is its own
-- migration version (the value is committed before M2 uses it, D-63 precedent); a direct update of an order to
-- 'ready' is still refused with 23514 by the edge trigger (orders_before_update, BEFORE, fires before orders_shape).
-- Later parts (A3, A5: owner columns, ready edges, AC-1..AC-5) are appended to this file by their own test: commits.
-- Expected (part 1):
--   enum_range(null::public.order_state) = {locked,queued,preparing,ready,served,completed,cancelled} (enum order);
--   USAGE on public.order_state for authenticated and service_role (unchanged by M1);
--   supabase_migrations.schema_migrations holds version 20261224000001;
--   a queued tea updated directly to 'ready' as the owner → '23514 orders: invalid transition' (queued → ready is not an
--   edge before or after 11-A5, so this row is stable across 11; pinned by message, T-1).
-- Fixtures: test-utils/checkin_prelude_04.psql (helpers only). One fresh centre ("E2E O63 A", slug e2e-o63-a) with a
-- tea flavour, a temperature and a shake (menu text, not person data). The probe writes a guest visit + one tea order
-- (no membership, no user) as the owner in a subtransaction that is always rolled back; no fixture centre, menu or
-- wallet is read or written.
-- No case aborts the file: the enum read goes through to_regtype, the migration-history read through dynamic SQL
-- guarded by to_regclass, the update probe runs inside an exception block (result 'ok' | '<sqlstate> <message>' |
-- 'setup failed: …').
-- Red before 11-M1 (A2, CI db): the enum line (have {locked,queued,preparing,served,completed,cancelled}), the version
-- line (have 'absent') and the direct-update line (have '22P02 invalid input value for enum order_state: "ready"').
-- Guard (ok before and after): the USAGE line.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

-- helpers -----------------------------------------------------------------------------------------------------------
-- 'present' / 'absent' for a migration version in the CLI's history table ('no migration table' if it is missing)
create function pg_temp.mig63(p_version text) returns text language plpgsql stable as $$
declare n integer;
begin
  if to_regclass('supabase_migrations.schema_migrations') is null then
    return 'no migration table';
  end if;
  execute 'select count(*)::int from supabase_migrations.schema_migrations where version = $1' into n using p_version;
  return case when n > 0 then 'present' else 'absent' end;
end $$;

\ir test-utils/checkin_prelude_04.psql

do $$
begin
  perform pg_temp.ck_center('A', 'e2e-o63-a', 'E2E O63 A', 'Asia/Kolkata', true);
end $$;
-- own statements: pg_temp.ck is STABLE and does not see labels inserted in the same DO block (0032 note)
select pg_temp.ck_item('A', 'tea', 'tea_flavor', 'e2e-o63-ginger', 'E2E O63 Ginger', true);
select pg_temp.ck_item('A', 'hot', 'tea_temperature', 'e2e-o63-hot', 'E2E O63 Hot', true);
select pg_temp.ck_item('A', 'shake', 'shake', 'e2e-o63-vanilla', 'E2E O63 Vanilla', true);

create function pg_temp.id63(p text) returns uuid language sql immutable as $$
  select md5('e2e-o63-' || p)::uuid $$;
-- the guest visit (kind guest, no membership, no user; active, token 1) and its queued tea
create function pg_temp.gv63() returns text language sql stable as $$
  select format('insert into public.visits (id, kind, membership_id, user_id, center_id, service_day, token_no, status, '
                'request_id) values (%L, ''guest'', null, null, %L, ''2026-12-24'', 1, ''active'', gen_random_uuid())',
                pg_temp.id63('visit'), pg_temp.ck('A')) $$;
create function pg_temp.tea63() returns text language sql stable as $$
  select format(
    'insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
    'temperature_id, temperature_code, temperature_label, surprise) values (%L, %L, null, %L, ''tea'', ''queued'', %L, '
    '''e2e-o63-ginger'', ''E2E O63 Ginger'', %L, ''e2e-o63-hot'', ''E2E O63 Hot'', false)',
    pg_temp.id63('tea'), pg_temp.id63('visit'), pg_temp.ck('A'), pg_temp.ck('A:tea'), pg_temp.ck('A:hot')) $$;
-- try63(setup[], probe): setup statements then the probe, as the owner, in a subtransaction that is always rolled back.
-- 'ok' | '<sqlstate> <message>' | 'setup failed: <sqlstate> <message>'. Never raises.
create function pg_temp.try63(p_setup text[], p_probe text) returns text language plpgsql as $$
declare v text; s text;
begin
  perform pg_temp.ck_owner();
  begin
    begin
      foreach s in array coalesce(p_setup, '{}'::text[]) loop
        execute s;
      end loop;
    exception when others then
      v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
      raise exception 'try63 rollback' using errcode = 'WP063';
    end;
    begin
      execute p_probe;
      v := 'ok';
    exception when others then
      v := sqlstate || ' ' || sqlerrm;
    end;
    raise exception 'try63 rollback' using errcode = 'WP063';
  exception when sqlstate 'WP063' then
    null;
  end;
  return v;
end $$;

-- =====================================================================================================================
-- Part 1 — A2: 11-M1 order_state 'ready' (4)

-- FR-1 enum (1) -----------------------------------------------------------------------------------------------------
select is(
  case when to_regtype('public.order_state') is null then 'missing'
       else (select array_agg(e.enumlabel::text order by e.enumsortorder)::text
               from pg_enum e where e.enumtypid = to_regtype('public.order_state')) end,
  '{locked,queued,preparing,ready,served,completed,cancelled}',
  '0063 A2: order_state labels in enum order = locked, queued, preparing, ready, served, completed, cancelled');

-- USAGE unchanged (1) -----------------------------------------------------------------------------------------------
select is(
  case when to_regtype('public.order_state') is null then 'missing'
       else format('authenticated=%s service_role=%s',
                   has_type_privilege('authenticated', to_regtype('public.order_state'), 'USAGE')::text,
                   has_type_privilege('service_role', to_regtype('public.order_state'), 'USAGE')::text) end,
  'authenticated=true service_role=true',
  '0063 A2: order_state USAGE for authenticated and service_role (unchanged by M1)');

-- M1 own migration version (1) --------------------------------------------------------------------------------------
select is(pg_temp.mig63('20261224000001'), 'present',
  '0063 A2: M1 is its own migration version 20261224000001 (ready committed before M2 uses it)');

-- direct update to ready refused by the edge trigger (1) -------------------------------------------------------------
select is(
  pg_temp.try63(array[pg_temp.gv63(), pg_temp.tea63()],
                format('update public.orders set state = ''ready'' where id = %L', pg_temp.id63('tea'))),
  '23514 orders: invalid transition',
  '0063 A2: a direct owner update queued -> ready is refused 23514 by the edge trigger (orders_before_update)');

select * from finish();
rollback;
