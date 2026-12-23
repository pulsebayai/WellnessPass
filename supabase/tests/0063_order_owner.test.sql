-- 11 step A2 (11-M1 20261224000001_order_ready_state; spec "Data model changes" M1, FR-1; plan.md A2, N-1, T-1).
-- Part 1 (A2): the order_state enum gains 'ready' after 'preparing'; USAGE on the type unchanged; M1 is its own
-- migration version (the value is committed before M2 uses it, D-63 precedent); a direct update of an order to
-- 'ready' is still refused with 23514 by the edge trigger (orders_before_update, BEFORE, fires before orders_shape).
-- Later parts (A3, A5: owner columns, ready edges, AC-1..AC-5) are appended to this file by their own test: commits.
-- Part 2 (A3; 11-M2 20261224000002_queue_workflow Parts 1 and 3 subset, spec FR-2, AC-4 index half; plan A3, T-1):
--   columns ready_at timestamptz, owner_id uuid (no FK), owner_since timestamptz: nullable, no default, in that order,
--   after 10's ice_* columns; orders_before_insert nulls the three (a supplied value is ignored);
--   orders_ready_time (CHECK, by name) and the widened orders_preparing_time / orders_shape (ready accepted, ready
--   without preparing_at or ready_at refused); unique partial index orders_one_open_per_owner on (owner_id) where state
--   in (preparing, ready): a second open order for one owner → 23505 within a centre and kind, across kinds, across
--   centres and while the first is ready; a cancelled order keeps its owner and frees the person; two owners coexist;
--   migration version 20261224000002 present.
--   Technique: shapes are written directly as the owner with orders_before_update disabled inside a rolled-back
--   subtransaction (the 0038 tv21_backdate precedent; the disable comes before any orders UPDATE, so no pending
--   orders_state_consistent event blocks the ALTER), so these rows do not depend on the edge/owner trigger rules that
--   A5 changes; every written row also satisfies A5's orders_owner_shape (owner_id and owner_since set while open).
--   The backfill and its two 55000 refusals run only inside the migration and are proven at A7 by 11_down.test.sh
--   (plan A3 "The backfill/refusal paths are proven at A7").
-- Red before 11-M2 (A3, CI db): every part-2 row — columns 'missing', version 'absent', index/constraint 'missing',
--   and each probe '42703 column "owner_id" … does not exist' (or 'setup failed: 42703 …').
-- Expected (part 1):
--   enum_range(null::public.order_state) = {locked,queued,preparing,ready,served,completed,cancelled} (enum order);
--   USAGE on public.order_state for authenticated and service_role (unchanged by M1);
--   supabase_migrations.schema_migrations holds version 20261224000001;
--   a queued tea updated directly to 'ready' as the owner → '23514 orders: invalid transition' (queued → ready is not an
--   edge before or after 11-A5, so this row is stable across 11; pinned by message, T-1).
-- Part 3 (A5; 11-M2 Part 3 orders_owner_shape, Part 4 orders_before_update = 10's body + edits (1)–(5); spec AC-1
--   takeover update, AC-2, AC-3; plan A5): with the trigger ENABLED. queued → preparing needs an owner (23514 'orders:
--   owner required'); a same-state update passes only in preparing/ready with a non-null owner that changes (takeover:
--   owner_since = now(), state, state_changed_at and every timestamp kept); any other owner change, a null owner
--   included, → 23514 'orders: owner changes only at start or takeover'; the same state without an owner change → 23514
--   'orders: invalid transition'; ready_at = now() on entering ready (a supplied value overwritten), then never changed;
--   owner_since by the trigger only; the owner stays on the row after served/cancelled (history). orders_owner_shape
--   exists and refuses an owner on locked/queued, no owner on preparing/ready, owner without owner_since otherwise.
--   Older values are planted with orders_before_update disabled (2000-01-01), the pending orders_state_consistent event
--   fired, and the trigger re-enabled inside the rolled-back case (0033 t33_plant precedent).
-- Red before 11-A5 (CI db): part-3 rows against 10's trigger: the start without owner and the owner-change rows answer
--   'ok' (no owner rule), the takeover rows '23514 orders: invalid transition' (same state), the ready rows
--   '23514 orders: invalid transition' (no ready edge), owner_since stays null, and orders_owner_shape is 'missing'.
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
select plan(44);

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
-- part 2 (A3): a second fresh centre for the cross-centre index case
do $$
begin
  perform pg_temp.ck_center('B', 'e2e-o63-b', 'E2E O63 B', 'Asia/Kolkata', true);
end $$;
select pg_temp.ck_item('B', 'tea', 'tea_flavor', 'e2e-o63-b-ginger', 'E2E O63 B Ginger', true);
select pg_temp.ck_item('B', 'hot', 'tea_temperature', 'e2e-o63-b-hot', 'E2E O63 B Hot', true);
select pg_temp.ck_item('B', 'shake', 'shake', 'e2e-o63-b-vanilla', 'E2E O63 B Vanilla', true);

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

-- =====================================================================================================================
-- Part 2 — A3: 11-M2 Parts 1 and 3 subset (owner columns, ready CHECKs, orders_one_open_per_owner) (20)

-- part-2 helpers ------------------------------------------------------------------------------------------------------
-- guest visit p_v (kind guest, active, no membership, no user) at centre p_c with token p_tok
create function pg_temp.gv63b(p_v text, p_c text, p_tok int) returns text language sql stable as $$
  select format('insert into public.visits (id, kind, membership_id, user_id, center_id, service_day, token_no, status, '
                'request_id) values (%L, ''guest'', null, null, %L, ''2026-12-24'', %s, ''active'', gen_random_uuid())',
                pg_temp.id63(p_v), pg_temp.ck(p_c), p_tok) $$;
-- queued tea p_o of visit p_v at centre p_c (p_cols / p_vals: extra columns and their values, each with a leading ', ')
create function pg_temp.tea63b(p_o text, p_v text, p_c text, p_cols text default '', p_vals text default '')
  returns text language sql stable as $$
  select format(
    'insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
    'temperature_id, temperature_code, temperature_label, surprise%s) values (%L, %L, null, %L, ''tea'', ''queued'', %L, '
    '''e2e-o63-tea'', ''E2E O63 Tea'', %L, ''e2e-o63-hot'', ''E2E O63 Hot'', false%s)',
    p_cols, pg_temp.id63(p_o), pg_temp.id63(p_v), pg_temp.ck(p_c), pg_temp.ck(p_c || ':tea'), pg_temp.ck(p_c || ':hot'),
    p_vals) $$;
-- locked shake p_o of visit p_v at centre p_c
create function pg_temp.shake63b(p_o text, p_v text, p_c text) returns text language sql stable as $$
  select format(
    'insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, surprise) '
    'values (%L, %L, null, %L, ''shake'', ''locked'', %L, ''e2e-o63-shake'', ''E2E O63 Shake'', false)',
    pg_temp.id63(p_o), pg_temp.id63(p_v), pg_temp.ck(p_c), pg_temp.ck(p_c || ':shake')) $$;
-- the trigger switch (first setup statement that touches orders after the inserts; no orders UPDATE before it)
create function pg_temp.off63() returns text language sql immutable as $$
  select 'alter table public.orders disable trigger orders_before_update' $$;
-- direct shape write of order p_o: state p_s ('preparing' | 'ready' | 'cancelled'), owner p_owner (label → uuid),
-- with the timestamps that state needs (queued_at kept or now(); ready_at only for ready; cancelled_at for cancelled)
create function pg_temp.set63(p_o text, p_s text, p_owner text) returns text language sql stable as $$
  select format(
    'update public.orders set state = %L, queued_at = coalesce(queued_at, now()), preparing_at = now(), '
    'ready_at = %s, cancelled_at = %s, owner_id = %L, owner_since = now() where id = %L',
    p_s, case when p_s = 'ready' then 'now()' else 'null' end, case when p_s = 'cancelled' then 'now()' else 'null' end,
    pg_temp.id63('owner:' || p_owner), pg_temp.id63(p_o)) $$;
-- q63(setup[], select): setup then the one-value SELECT, as the owner, always rolled back; '<null>' | value |
-- '<sqlstate> <message>' | 'setup failed: …'. Never raises.
create function pg_temp.q63(p_setup text[], p_probe text) returns text language plpgsql as $$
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
      raise exception 'q63 rollback' using errcode = 'WP063';
    end;
    begin
      execute p_probe into v;
      v := coalesce(v, '<null>');
    exception when others then
      v := sqlstate || ' ' || sqlerrm;
    end;
    raise exception 'q63 rollback' using errcode = 'WP063';
  exception when sqlstate 'WP063' then
    null;
  end;
  return v;
end $$;
-- one column of public.orders: 'type|notnull=…|default=…' or 'missing'
create function pg_temp.col63(p_name text) returns text language sql stable as $$
  select coalesce((select format('%s|notnull=%s|default=%s', format_type(a.atttypid, a.atttypmod), a.attnotnull::text, a.atthasdef::text)
                     from pg_attribute a
                    where a.attrelid = 'public.orders'::regclass and a.attname = p_name and a.attnum > 0
                      and not a.attisdropped), 'missing') $$;

-- FR-2 columns (5) ----------------------------------------------------------------------------------------------------
select is(pg_temp.col63('ready_at'), 'timestamp with time zone|notnull=false|default=false',
  '0063 A3: orders.ready_at timestamptz, nullable, no default');
select is(pg_temp.col63('owner_id'), 'uuid|notnull=false|default=false',
  '0063 A3: orders.owner_id uuid, nullable, no default');
select is(pg_temp.col63('owner_since'), 'timestamp with time zone|notnull=false|default=false',
  '0063 A3: orders.owner_since timestamptz, nullable, no default');
select is(
  (select coalesce(string_agg(a.attname::text, ',' order by a.attnum) filter (where a.attname in ('ready_at', 'owner_id', 'owner_since')), '')
          || '|after_ice=' || coalesce((min(a.attnum) filter (where a.attname in ('ready_at', 'owner_id', 'owner_since'))
                                        > max(a.attnum) filter (where a.attname in ('ice_id', 'ice_code', 'ice_label')))::text, 'missing')
     from pg_attribute a
    where a.attrelid = 'public.orders'::regclass and a.attnum > 0 and not a.attisdropped),
  'ready_at,owner_id,owner_since|after_ice=true',
  '0063 A3: the three columns are appended in spec order (ready_at, owner_id, owner_since) after 10''s ice_* columns');
select is(
  coalesce((select format('fk=%s', count(*))
              from pg_constraint c
             where c.conrelid = 'public.orders'::regclass and c.contype = 'f'
               and (select a.attnum from pg_attribute a
                     where a.attrelid = 'public.orders'::regclass and a.attname = 'owner_id' and not a.attisdropped) = any (c.conkey)
            having (select count(*) from pg_attribute a
                     where a.attrelid = 'public.orders'::regclass and a.attname = 'owner_id' and not a.attisdropped) = 1),
           'missing'),
  'fk=0',
  '0063 A3: orders.owner_id has no foreign key (FR-2: like audit_events.actor_id, account teardown never blocked)');

-- M2 version, constraint and index by name (4) --------------------------------------------------------------------------
select is(pg_temp.mig63('20261224000002'), 'present',
  '0063 A3: M2 is migration version 20261224000002');
select is(
  coalesce((select format('%s|validated=%s', c.contype, c.convalidated::text) from pg_constraint c
             where c.conrelid = 'public.orders'::regclass and c.conname = 'orders_ready_time'), 'missing'),
  'c|validated=true',
  '0063 A3: CHECK orders_ready_time exists on public.orders (validated)');
select is(
  coalesce((select format('unique=%s|cols=%s|partial=%s', i.indisunique::text,
                          (select string_agg(a.attname::text, ',' order by k.n)
                             from unnest(i.indkey::int2[]) with ordinality as k(attnum, n)
                             join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum),
                          (i.indpred is not null)::text)
              from pg_index i
             where i.indexrelid = to_regclass('public.orders_one_open_per_owner') and i.indrelid = 'public.orders'::regclass),
           'missing'),
  'unique=true|cols=owner_id|partial=true',
  '0063 A3: orders_one_open_per_owner is a unique partial index on public.orders (owner_id)');
select is(
  coalesce((select array(select distinct r.m[1]
                           from regexp_matches(pg_get_expr(i.indpred, i.indrelid), '''([a-z_]+)''::', 'g') as r(m)
                          order by 1)::text
              from pg_index i where i.indexrelid = to_regclass('public.orders_one_open_per_owner')), 'missing'),
  '{preparing,ready}',
  '0063 A3: orders_one_open_per_owner predicate names exactly the open states preparing and ready');

-- orders_before_insert nulls the three columns (1) --------------------------------------------------------------------
select is(
  pg_temp.q63(array[pg_temp.gv63b('p2:v1', 'A', 1),
                    pg_temp.tea63b('p2:t1', 'p2:v1', 'A', ', ready_at, owner_id, owner_since',
                                   format(', now(), %L, now()', pg_temp.id63('owner:X')))],
              format('select (ready_at is null and owner_id is null and owner_since is null)::text from public.orders where id = %L',
                     pg_temp.id63('p2:t1'))),
  'true',
  '0063 A3: orders_before_insert ignores a supplied ready_at, owner_id and owner_since (all null after insert)');

-- ready shapes: orders_shape, orders_preparing_time, orders_ready_time (4) ------------------------------------------------
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.tea63b('p2:t1', 'p2:v1', 'A'), pg_temp.off63()],
                pg_temp.set63('p2:t1', 'ready', 'X')),
  'ok',
  '0063 A3: a tea row in ready with preparing_at, ready_at and an owner passes every CHECK (orders_shape accepts tea ready)');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.shake63b('p2:s1', 'p2:v1', 'A'), pg_temp.off63()],
                pg_temp.set63('p2:s1', 'ready', 'X')),
  'ok',
  '0063 A3: a shake row in ready with queued_at, preparing_at, ready_at and an owner passes every CHECK (orders_shape accepts shake ready)');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.tea63b('p2:t1', 'p2:v1', 'A'), pg_temp.off63()],
                replace(pg_temp.set63('p2:t1', 'ready', 'X'), 'ready_at = now()', 'ready_at = null')),
  '23514 new row for relation "orders" violates check constraint "orders_ready_time"',
  '0063 A3: a ready row without ready_at → 23514 orders_ready_time');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.tea63b('p2:t1', 'p2:v1', 'A'), pg_temp.off63()],
                replace(pg_temp.set63('p2:t1', 'ready', 'X'), 'preparing_at = now()', 'preparing_at = null')),
  '23514 new row for relation "orders" violates check constraint "orders_preparing_time"',
  '0063 A3: a ready row without preparing_at → 23514 orders_preparing_time (ready added to its state list)');

-- AC-4 index half: one open order per owner (6) -------------------------------------------------------------------------
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.tea63b('p2:t1', 'p2:v1', 'A'),
                      pg_temp.gv63b('p2:v2', 'A', 2), pg_temp.tea63b('p2:t2', 'p2:v2', 'A'),
                      pg_temp.off63(), pg_temp.set63('p2:t1', 'preparing', 'X')],
                pg_temp.set63('p2:t2', 'preparing', 'X')),
  '23505 duplicate key value violates unique constraint "orders_one_open_per_owner"',
  '0063 A3 AC-4: owner X preparing a tea at A, a second tea at A preparing for X → 23505 orders_one_open_per_owner');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.tea63b('p2:t1', 'p2:v1', 'A'),
                      pg_temp.gv63b('p2:v2', 'A', 2), pg_temp.shake63b('p2:s2', 'p2:v2', 'A'),
                      pg_temp.off63(), pg_temp.set63('p2:t1', 'preparing', 'X')],
                pg_temp.set63('p2:s2', 'preparing', 'X')),
  '23505 duplicate key value violates unique constraint "orders_one_open_per_owner"',
  '0063 A3 AC-4: owner X preparing a tea at A, a shake at A preparing for X → 23505 (across kinds)');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.tea63b('p2:t1', 'p2:v1', 'A'),
                      pg_temp.gv63b('p2:v3', 'B', 1), pg_temp.tea63b('p2:t3', 'p2:v3', 'B'),
                      pg_temp.off63(), pg_temp.set63('p2:t1', 'preparing', 'X')],
                pg_temp.set63('p2:t3', 'preparing', 'X')),
  '23505 duplicate key value violates unique constraint "orders_one_open_per_owner"',
  '0063 A3 AC-4: owner X preparing a tea at A, a tea at B preparing for X → 23505 (across centres)');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.tea63b('p2:t1', 'p2:v1', 'A'),
                      pg_temp.gv63b('p2:v2', 'A', 2), pg_temp.shake63b('p2:s2', 'p2:v2', 'A'),
                      pg_temp.off63(), pg_temp.set63('p2:t1', 'ready', 'X')],
                pg_temp.set63('p2:s2', 'preparing', 'X')),
  '23505 duplicate key value violates unique constraint "orders_one_open_per_owner"',
  '0063 A3 AC-4: owner X holding a tea in ready, a shake preparing for X → 23505 (ready is open)');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.tea63b('p2:t1', 'p2:v1', 'A'),
                      pg_temp.gv63b('p2:v2', 'A', 2), pg_temp.tea63b('p2:t2', 'p2:v2', 'A'),
                      pg_temp.off63(), pg_temp.set63('p2:t1', 'preparing', 'X')],
                pg_temp.set63('p2:t2', 'preparing', 'Y')),
  'ok',
  '0063 A3 AC-4 guard: two different owners each hold one open tea at A');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p2:v1', 'A', 1), pg_temp.tea63b('p2:t1', 'p2:v1', 'A'),
                      pg_temp.gv63b('p2:v2', 'A', 2), pg_temp.tea63b('p2:t2', 'p2:v2', 'A'),
                      pg_temp.off63(), pg_temp.set63('p2:t1', 'cancelled', 'X')],
                pg_temp.set63('p2:t2', 'preparing', 'X')),
  'ok',
  '0063 A3 AC-4 guard: a cancelled order keeps owner X as history and does not count; X may hold a new open order');

-- =====================================================================================================================
-- Part 3 — A5: the cut-over trigger rules and orders_owner_shape (20)

-- part-3 helpers ------------------------------------------------------------------------------------------------------
-- the guest visit p3:v1 at A with its queued tea p3:t1 and locked shake p3:s1 (trigger on)
create function pg_temp.base63() returns text[] language sql stable as $$
  select array[pg_temp.gv63b('p3:v1', 'A', 1), pg_temp.tea63b('p3:t1', 'p3:v1', 'A'), pg_temp.shake63b('p3:s1', 'p3:v1', 'A')] $$;
-- plant63(state): base63 + the tea planted in `state` ('preparing' | 'ready') for owner X, every timestamp and owner_since
-- = 2000-01-01, with the trigger off; then the pending consistency event fired and the trigger back ON
create function pg_temp.plant63(p_s text) returns text[] language sql stable as $$
  select pg_temp.base63() || array[
    pg_temp.off63(),
    format('update public.orders set state = %L, queued_at = %L, preparing_at = %L, ready_at = %s, state_changed_at = %L, '
           'owner_id = %L, owner_since = %L where id = %L',
           p_s, '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z',
           case when p_s = 'ready' then quote_literal('2000-01-01T00:00:00Z') else 'null' end, '2000-01-01T00:00:00Z',
           pg_temp.id63('owner:X'), '2000-01-01T00:00:00Z', pg_temp.id63('p3:t1')),
    'set constraints public.orders_state_consistent immediate',
    'alter table public.orders enable trigger orders_before_update',
    'set constraints public.orders_state_consistent deferred'] $$;
-- up63(order, set-clause): one owner UPDATE
create function pg_temp.up63(p_o text, p_set text) returns text language sql stable as $$
  select format('update public.orders set %s where id = %L', p_set, pg_temp.id63(p_o)) $$;
-- ret63(order, set-clause, select-list): the UPDATE … RETURNING read as one text value
create function pg_temp.ret63(p_o text, p_set text, p_sel text) returns text language sql stable as $$
  select format('with u as (update public.orders set %s where id = %L returning *) select %s from u', p_set, pg_temp.id63(p_o), p_sel) $$;
create function pg_temp.ox63(p text) returns text language sql stable as $$ select quote_literal(pg_temp.id63('owner:' || p)) $$;
create function pg_temp.y2k63() returns text language sql immutable as $$ select '''2000-01-01T00:00:00Z''::timestamptz' $$;

-- AC-3 start (3) --------------------------------------------------------------------------------------------------------
select is(pg_temp.try63(pg_temp.base63(), pg_temp.up63('p3:t1', 'state = ''preparing''')),
  '23514 orders: owner required',
  '0063 A5 AC-3: queued -> preparing without an owner → 23514 orders: owner required');
select is(
  pg_temp.q63(pg_temp.base63(),
    pg_temp.ret63('p3:t1', format('state = ''preparing'', owner_id = %s, owner_since = %s', pg_temp.ox63('X'), pg_temp.y2k63()),
      format('format(''%%s|%%s|%%s|%%s'', state, (owner_id = %s)::text, (owner_since = now())::text, (owner_since = preparing_at)::text)', pg_temp.ox63('X')))),
  'preparing|true|true|true',
  '0063 A5 AC-3/AC-6: queued -> preparing with owner X → owner X, owner_since = now() = preparing_at (a supplied owner_since ignored)');
select is(pg_temp.try63(pg_temp.base63(), pg_temp.up63('p3:s1', format('state = ''queued'', owner_id = %s', pg_temp.ox63('X')))),
  '23514 orders: owner changes only at start or takeover',
  '0063 A5 AC-3: shake locked -> queued that sets an owner → 23514 owner changes only at start or takeover');

-- AC-1 takeover update and same-state refusals (5) ----------------------------------------------------------------------
select is(
  pg_temp.q63(pg_temp.plant63('preparing'),
    pg_temp.ret63('p3:t1', format('owner_id = %s', pg_temp.ox63('Y')),
      format('format(''%%s|%%s|%%s|%%s|%%s'', state, (owner_id = %s)::text, (owner_since = now())::text, (preparing_at = %s)::text, (state_changed_at = %s)::text)',
             pg_temp.ox63('Y'), pg_temp.y2k63(), pg_temp.y2k63()))),
  'preparing|true|true|true|true',
  '0063 A5 AC-1/AC-16: takeover in preparing (X → Y): state kept, owner Y, owner_since = now(), preparing_at and state_changed_at kept');
select is(
  pg_temp.q63(pg_temp.plant63('ready'),
    pg_temp.ret63('p3:t1', format('owner_id = %s', pg_temp.ox63('Y')),
      format('format(''%%s|%%s|%%s|%%s|%%s'', state, (owner_id = %s)::text, (owner_since = now())::text, (ready_at = %s)::text, (state_changed_at = %s)::text)',
             pg_temp.ox63('Y'), pg_temp.y2k63(), pg_temp.y2k63()))),
  'ready|true|true|true|true',
  '0063 A5 AC-1/AC-16: takeover in ready (X → Y): state kept, owner Y, owner_since = now(), ready_at and state_changed_at kept');
select is(pg_temp.try63(pg_temp.plant63('preparing'), pg_temp.up63('p3:t1', 'state = ''preparing''')),
  '23514 orders: invalid transition',
  '0063 A5 AC-1: same state (preparing) without an owner change → 23514 orders: invalid transition');
select is(pg_temp.try63(pg_temp.plant63('ready'), pg_temp.up63('p3:t1', 'owner_id = null')),
  '23514 orders: invalid transition',
  '0063 A5 AC-1: same state (ready) with the owner set to null → 23514 orders: invalid transition (a takeover needs a new owner)');
select is(pg_temp.try63(pg_temp.base63(), pg_temp.up63('p3:t1', format('owner_id = %s', pg_temp.ox63('X')))),
  '23514 orders: invalid transition',
  '0063 A5 AC-1: same state queued with an owner set → 23514 orders: invalid transition (no takeover outside preparing/ready)');

-- AC-3 owner kept on every other state change (4) -----------------------------------------------------------------------
select is(pg_temp.try63(pg_temp.plant63('preparing'), pg_temp.up63('p3:t1', format('state = ''ready'', owner_id = %s', pg_temp.ox63('Y')))),
  '23514 orders: owner changes only at start or takeover',
  '0063 A5 AC-3: preparing -> ready that changes the owner → 23514 owner changes only at start or takeover');
select is(pg_temp.try63(pg_temp.plant63('preparing'), pg_temp.up63('p3:t1', 'state = ''cancelled'', owner_id = null')),
  '23514 orders: owner changes only at start or takeover',
  '0063 A5 AC-3: preparing -> cancelled that clears the owner → 23514 owner changes only at start or takeover');
select is(
  pg_temp.q63(pg_temp.plant63('ready'),
    pg_temp.ret63('p3:t1', 'state = ''served''',
      format('format(''%%s|%%s|%%s'', state, (owner_id = %s)::text, (owner_since = %s)::text)', pg_temp.ox63('X'), pg_temp.y2k63()))),
  'served|true|true',
  '0063 A5 AC-3: ready -> served keeps owner X and owner_since on the row (history)');
select is(
  pg_temp.q63(pg_temp.plant63('preparing'),
    pg_temp.ret63('p3:t1', 'state = ''cancelled''',
      format('format(''%%s|%%s|%%s'', state, (owner_id = %s)::text, (owner_since = %s)::text)', pg_temp.ox63('X'), pg_temp.y2k63()))),
  'cancelled|true|true',
  '0063 A5 AC-3/AC-18: preparing -> cancelled keeps owner X as history (the index no longer counts it)');

-- AC-2 ready_at (3) and owner_since kept (1) -----------------------------------------------------------------------------
select is(
  pg_temp.q63(pg_temp.plant63('preparing'),
    pg_temp.ret63('p3:t1', format('state = ''ready'', ready_at = %s, owner_since = now()', pg_temp.y2k63()),
      format('format(''%%s|%%s|%%s|%%s|%%s'', state, (ready_at = now())::text, (preparing_at = %s)::text, (owner_since = %s)::text, (state_changed_at = now())::text)',
             pg_temp.y2k63(), pg_temp.y2k63()))),
  'ready|true|true|true|true',
  '0063 A5 AC-2: preparing -> ready sets ready_at = now() (a supplied value overwritten); preparing_at and owner_since kept; state_changed_at = now()');
select is(
  pg_temp.q63(pg_temp.plant63('ready'),
    pg_temp.ret63('p3:t1', 'state = ''served'', ready_at = now()',
      format('format(''%%s|%%s|%%s'', state, (ready_at = %s)::text, (served_at = now())::text)', pg_temp.y2k63()))),
  'served|true|true',
  '0063 A5 AC-2: ready -> served keeps the earlier ready_at even when the UPDATE supplies one; served_at = now()');
select is(
  pg_temp.q63(pg_temp.plant63('preparing'),
    pg_temp.ret63('p3:t1', 'state = ''cancelled''', 'format(''%s|%s'', state, (ready_at is null)::text)')),
  'cancelled|true',
  '0063 A5 AC-2: preparing -> cancelled leaves ready_at null (only entering ready sets it)');
select is(
  pg_temp.q63(pg_temp.base63(),
    format('with i as (select 1) select (select ready_at is null and owner_id is null and owner_since is null from public.orders where id = %L)::text',
           pg_temp.id63('p3:s1'))),
  'true',
  '0063 A5 AC-2/AC-3 guard: a fresh locked shake has no ready_at, owner or owner_since');

-- orders_owner_shape (4) --------------------------------------------------------------------------------------------------
select is(
  coalesce((select format('%s|validated=%s', c.contype, c.convalidated::text) from pg_constraint c
             where c.conrelid = 'public.orders'::regclass and c.conname = 'orders_owner_shape'), 'missing'),
  'c|validated=true',
  '0063 A5: CHECK orders_owner_shape exists on public.orders (validated)');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p3:v1', 'A', 1), pg_temp.tea63b('p3:t1', 'p3:v1', 'A'), pg_temp.off63()],
                replace(replace(pg_temp.set63('p3:t1', 'preparing', 'X'), format('owner_id = %L', pg_temp.id63('owner:X')), 'owner_id = null'),
                        'owner_since = now()', 'owner_since = null')),
  '23514 new row for relation "orders" violates check constraint "orders_owner_shape"',
  '0063 A5 AC-3: a preparing row without an owner (trigger off) → 23514 orders_owner_shape');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p3:v1', 'A', 1), pg_temp.tea63b('p3:t1', 'p3:v1', 'A'), pg_temp.off63()],
                pg_temp.up63('p3:t1', format('owner_id = %s, owner_since = now()', pg_temp.ox63('X')))),
  '23514 new row for relation "orders" violates check constraint "orders_owner_shape"',
  '0063 A5 AC-3: a queued row with an owner (trigger off) → 23514 orders_owner_shape');
select is(
  pg_temp.try63(array[pg_temp.gv63b('p3:v1', 'A', 1), pg_temp.tea63b('p3:t1', 'p3:v1', 'A'), pg_temp.off63()],
                replace(pg_temp.set63('p3:t1', 'cancelled', 'X'), 'owner_since = now()', 'owner_since = null')),
  '23514 new row for relation "orders" violates check constraint "orders_owner_shape"',
  '0063 A5 AC-3: a cancelled row with an owner but no owner_since (trigger off) → 23514 orders_owner_shape');

select * from finish();
rollback;
