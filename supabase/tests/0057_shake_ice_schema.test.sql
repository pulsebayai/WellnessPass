-- 10 step S2 (10-M1 20261222000001_shake_ice_kind; AC-1; D-68 proposed, owner Q-1 (a) 22 Dec).
-- Spec: "Data model changes" M1 (exact migration text), AC-1, Test strategy §1 row "AC-1 enum"; plan.md S2 "tests first".
--   AC-1: enum_range(null::public.menu_item_kind) = {tea_flavor,tea_temperature,shake,shake_ice} (enum order; the
--     spec's AC-1 pins the label list, menu_item_kind is 10's own type change); USAGE on the type unchanged:
--     authenticated and service_role hold it (presence by role name, rule T-1; the type's PUBLIC default ACL is
--     untouched by M1 and not pinned here). M1 is its own migration version: 20261222000001 is recorded in
--     supabase_migrations.schema_migrations, so the value is committed before M2 (20261222000002) uses it.
-- S3 (10-M2 20261222000002_shake_ice_orders; appended, no S2 line changed except this header and the plan count):
--   AC-2: orders.ice_id uuid / ice_code text / ice_label text, nullable, appended (attnum greater than every 09 orders
--     column; rule T-1: no "last" or count pin); FK orders_ice_fk (ice_id, center_id) → menu_items (id, center_id)
--     ON DELETE RESTRICT; no index leading with ice_id (10's own object, absence allowed); the 09 orders indexes and
--     policy present by name; table grants unchanged (authenticated / service_role SELECT only; anon nothing); the
--     new columns readable by authenticated (covered by the table grant); no existing row holds an ice value.
--   AC-3: orders_shape (same name) — tea with any ice column → 23514 orders_shape; shake with 1 or 2 of the 3 → 23514
--     (all 6 partial combinations); shake all-null and all-set accepted. (0024 l.238–266 stay unedited.)
--   AC-4: orders_before_insert — a shake whose ice_id names this center's shake / tea temperature / tea flavor item →
--     23514 'orders: item kind'; another center's ice item → refused (23503 orders_ice_fk, or 23514 item kind when the
--     trigger's same-center lookup runs first — the spec leaves the order open, as 0024 does for item_id).
--   AC-5: orders_before_update — changing ice_id, ice_code or ice_label → 42501 'orders: only state, state_changed_at
--     and queued_at may change'; a state change of a shake that holds ice still works.
-- Every AC-3..AC-5 case runs in pg_temp.try57: a guest visit + orders written as the owner in a subtransaction that is
-- always rolled back (no row or pending deferred event outlives the case); the probe's outcome is 'ok' or
-- '<sqlstate> <message>'; a setup failure is 'setup failed: …' (never a file abort).
-- Red before 10-M2 (CI db): every AC-2 line ('missing' / 'raised 42703'); every AC-3..AC-5 line (42703 column
-- "ice_id" of relation "orders" does not exist, in the probe or as 'setup failed: 42703 …'). Guards (ok before and
-- after): the 09 index/policy names line and the table-grant line.
-- No case aborts the file: the enum read goes through to_regtype, the migration-history read through dynamic SQL
-- guarded by to_regclass (missing table → 'no migration table').
-- Red before 10-M1 (S2, CI db): the enum line (have {tea_flavor,tea_temperature,shake}) and the version line (have
-- 'absent'). Guard (ok before and after): the USAGE line.
begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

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



-- =====================================================================================================================
-- S3: 10-M2 orders ice columns, shape, kind, frozen (AC-2..AC-5) (27)
-- Fixtures: test-utils/checkin_prelude_04.psql (helpers only). Centers (fresh, "E2E I57 …", slugs e2e-i57-*): A with
-- tea / temperature / shake and two active shake_ice items, B with one shake_ice item. Menu labels "E2E I57 …" (menu
-- text, not person data). No user is made: every case writes a guest visit (no membership, no user). In-transaction,
-- rolled back; no fixture center, menu or wallet is read or written.
\ir test-utils/checkin_prelude_04.psql

do $$
begin
  perform pg_temp.ck_center('A', 'e2e-i57-a', 'E2E I57 A', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('B', 'e2e-i57-b', 'E2E I57 B', 'Asia/Kolkata', true);
end $$;
-- own statements: pg_temp.ck is STABLE and does not see labels inserted in the same DO block (0032 note)
select pg_temp.ck_item('A', 'tea', 'tea_flavor', 'e2e-i57-ginger', 'E2E I57 Ginger', true);
select pg_temp.ck_item('A', 'hot', 'tea_temperature', 'e2e-i57-hot', 'E2E I57 Hot', true);
select pg_temp.ck_item('A', 'shake', 'shake', 'e2e-i57-vanilla', 'E2E I57 Vanilla', true);
select pg_temp.ck_item('A', 'ice1', 'shake_ice', 'e2e-i57-with', 'E2E I57 With ice', true);
select pg_temp.ck_item('A', 'ice2', 'shake_ice', 'e2e-i57-without', 'E2E I57 Without ice', true);
select pg_temp.ck_item('B', 'ice', 'shake_ice', 'e2e-i57-b-with', 'E2E I57 B With ice', true);

-- helpers -----------------------------------------------------------------------------------------------------------
create function pg_temp.id57(p text) returns uuid language sql immutable as $$
  select md5('e2e-i57-' || p)::uuid $$;
-- the guest visit every case writes (owner; kind guest, no membership, no user; active, token 1)
create function pg_temp.gv57() returns text language sql stable as $$
  select format('insert into public.visits (id, kind, membership_id, user_id, center_id, service_day, token_no, status, '
                'request_id) values (%L, ''guest'', null, null, %L, ''2026-12-22'', 1, ''active'', gen_random_uuid())',
                pg_temp.id57('visit'), pg_temp.ck('A')) $$;
-- one order on that visit, naming the three ice columns (nulls allowed). Tea: flavor + temperature of A; shake: A's
-- shake. p_ice = an item label ('A:ice1', 'B:ice', …) or null; p_code / p_label the ice snapshot values or null.
create function pg_temp.ord57(p_kind text, p_ice text, p_code text, p_label text) returns text language sql stable as $$
  select case p_kind
    when 'tea' then format(
      'insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
      'temperature_id, temperature_code, temperature_label, surprise, ice_id, ice_code, ice_label) values (%L, %L, null, '
      '%L, ''tea'', ''queued'', %L, ''e2e-i57-ginger'', ''E2E I57 Ginger'', %L, ''e2e-i57-hot'', ''E2E I57 Hot'', false, '
      '%L::uuid, %L, %L)',
      pg_temp.id57('tea'), pg_temp.id57('visit'), pg_temp.ck('A'), pg_temp.ck('A:tea'), pg_temp.ck('A:hot'),
      case when p_ice is null then null else pg_temp.ck(p_ice) end, p_code, p_label)
    else format(
      'insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
      'surprise, ice_id, ice_code, ice_label) values (%L, %L, null, %L, ''shake'', ''locked'', %L, ''e2e-i57-vanilla'', '
      '''E2E I57 Vanilla'', false, %L::uuid, %L, %L)',
      pg_temp.id57('shake'), pg_temp.id57('visit'), pg_temp.ck('A'), pg_temp.ck('A:shake'),
      case when p_ice is null then null else pg_temp.ck(p_ice) end, p_code, p_label) end $$;
-- a valid tea (no ice) / a valid shake with A's ice1 snapshot
create function pg_temp.tea57() returns text language sql stable as $$ select pg_temp.ord57('tea', null, null, null) $$;
create function pg_temp.shakeice57() returns text language sql stable as $$
  select pg_temp.ord57('shake', 'A:ice1', 'e2e-i57-with', 'E2E I57 With ice') $$;
-- try57(setup[], probe): setup statements then the probe, as the owner, in a subtransaction that is always rolled back.
-- 'ok' | '<sqlstate> <message>' | 'setup failed: <sqlstate> <message>'. Never raises.
create function pg_temp.try57(p_setup text[], p_probe text) returns text language plpgsql as $$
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
      raise exception 'try57 rollback' using errcode = 'WP057';
    end;
    begin
      execute p_probe;
      v := 'ok';
    exception when others then
      v := sqlstate || ' ' || sqlerrm;
    end;
    raise exception 'try57 rollback' using errcode = 'WP057';
  exception when sqlstate 'WP057' then
    null;
  end;
  return v;
end $$;
-- only the sqlstate of a try57 result ('ok' stays 'ok'; a setup failure stays whole)
create function pg_temp.code57(p text) returns text language sql immutable as $$
  select case when p = 'ok' or p like 'setup failed:%' then p else split_part(p, ' ', 1) end $$;
-- one orders column as 'type=… null=… after09=…' ('missing' when absent)
create function pg_temp.col57(p_col text) returns text language sql stable as $$
  select coalesce((
    select format('type=%s nullable=%s after09=%s', format_type(a.atttypid, a.atttypmod), (not a.attnotnull)::text,
                  (a.attnum > (select max(b.attnum) from pg_attribute b
                                where b.attrelid = 'public.orders'::regclass and not b.attisdropped
                                  and b.attname in ('id', 'visit_id', 'user_id', 'center_id', 'kind', 'state', 'item_id',
                                                    'item_code', 'item_label', 'temperature_id', 'temperature_code',
                                                    'temperature_label', 'surprise', 'queued_at', 'state_changed_at',
                                                    'created_at', 'preparing_at', 'served_at', 'completed_at',
                                                    'cancelled_at')))::text)
      from pg_attribute a
     where a.attrelid = 'public.orders'::regclass and a.attname = p_col and a.attnum > 0 and not a.attisdropped),
    'missing') $$;

-- AC-2 columns, FK, index, grants, rows (9) ---------------------------------------------------------------------------
select is(pg_temp.col57(x.c), x.want, format('0057 AC-2: orders.%s %s, nullable, appended after every 09 column', x.c, x.t))
  from (values (1, 'ice_id', 'uuid', 'type=uuid nullable=true after09=true'),
               (2, 'ice_code', 'text', 'type=text nullable=true after09=true'),
               (3, 'ice_label', 'text', 'type=text nullable=true after09=true')) as x(i, c, t, want)
 order by x.i;
select is(
  coalesce((select format('type=%s cols=%s ref=%s(%s) on_delete=%s', k.contype,
                          (select string_agg(a.attname, ',' order by u.i) from unnest(k.conkey) with ordinality u(n, i)
                             join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.n),
                          regexp_replace(k.confrelid::regclass::text, '^public\.', ''),
                          (select string_agg(a.attname, ',' order by u.i) from unnest(k.confkey) with ordinality u(n, i)
                             join pg_attribute a on a.attrelid = k.confrelid and a.attnum = u.n),
                          k.confdeltype)
              from pg_constraint k
             where k.conrelid = 'public.orders'::regclass and k.conname = 'orders_ice_fk'), 'missing'),
  'type=f cols=ice_id,center_id ref=menu_items(id,center_id) on_delete=r',
  '0057 AC-2: orders_ice_fk FOREIGN KEY (ice_id, center_id) REFERENCES menu_items (id, center_id) ON DELETE RESTRICT');
select is(
  case when not exists (select 1 from pg_attribute a where a.attrelid = 'public.orders'::regclass
                                                       and a.attname = 'ice_id' and not a.attisdropped)
       then 'missing column'
       else format('indexes leading with ice_id=%s', (
              select count(*) from pg_index i
               where i.indrelid = 'public.orders'::regclass
                 and i.indkey[0] = (select a.attnum from pg_attribute a
                                     where a.attrelid = 'public.orders'::regclass and a.attname = 'ice_id'))) end,
  'indexes leading with ice_id=0',
  '0057 AC-2: no index on orders.ice_id (menu rows are never deleted, the FK reverse check never runs; spec Part 1)');
select is(
  array(select n from unnest(array['orders_pkey', 'orders_one_per_kind', 'orders_center_queue', 'orders_user',
                                   'policy:orders_select']) as u(n)
        except
        select c.relname::text from pg_index i join pg_class c on c.oid = i.indexrelid
         where i.indrelid = 'public.orders'::regclass
        except
        select 'policy:' || p.polname::text from pg_policy p where p.polrelid = 'public.orders'::regclass
        order by 1),
  '{}'::text[],
  'guard 0057 AC-2: the 09 orders indexes and policy orders_select are present by name (M2 changes none)');
select is(
  format('anon={%s} authenticated={%s} service_role={%s} authenticated_ice_label_select=%s',
         (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                                                  'REFERENCES', 'TRIGGER']) pr
           where has_table_privilege('anon', 'public.orders', pr)),
         (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                                                  'REFERENCES', 'TRIGGER']) pr
           where has_table_privilege('authenticated', 'public.orders', pr)),
         (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                                                  'REFERENCES', 'TRIGGER']) pr
           where has_table_privilege('service_role', 'public.orders', pr)),
         case when exists (select 1 from pg_attribute a where a.attrelid = 'public.orders'::regclass
                                                          and a.attname = 'ice_label' and not a.attisdropped)
              then has_column_privilege('authenticated', 'public.orders', 'ice_label', 'SELECT')::text
              else 'missing' end),
  'anon={} authenticated={SELECT} service_role={SELECT} authenticated_ice_label_select=true',
  '0057 AC-2: orders table grants unchanged (SELECT authenticated + service_role only) and cover the new columns');
create function pg_temp.icerows57() returns text language plpgsql as $$
declare n bigint;
begin
  execute 'select count(*) from public.orders where ice_id is not null or ice_code is not null or ice_label is not null'
    into n;
  return format('orders with an ice value=%s', n);
exception when others then
  return 'raised ' || sqlstate;
end $$;
select is(pg_temp.icerows57(), 'orders with an ice value=0',
  '0057 AC-2: no backfill — existing orders hold no ice value (all three columns null)');

-- AC-3 orders_shape (11) ----------------------------------------------------------------------------------------------
select is(pg_temp.try57(array[pg_temp.gv57(), pg_temp.tea57()], pg_temp.ord57('shake', null, null, null)), 'ok',
  '0057 AC-3: a shake with all three ice columns null is accepted (no-ice center, every order today)');
select is(pg_temp.try57(array[pg_temp.gv57(), pg_temp.tea57()], pg_temp.shakeice57()), 'ok',
  '0057 AC-3: a shake with ice_id / ice_code / ice_label all set (own shake_ice item) is accepted');
select is(pg_temp.try57(array[pg_temp.gv57()], pg_temp.ord57('tea', x.ice, x.code, x.label)),
  '23514 new row for relation "orders" violates check constraint "orders_shape"',
  format('0057 AC-3: a tea with %s → 23514 orders_shape (tea never carries ice)', x.d))
  from (values (1, 'A:ice1', 'e2e-i57-with', 'E2E I57 With ice', 'all three ice columns'),
               (2, null, 'e2e-i57-with', null, 'only ice_code'),
               (3, null, null, 'E2E I57 With ice', 'only ice_label')) as x(i, ice, code, label, d)
 order by x.i;
select is(pg_temp.try57(array[pg_temp.gv57(), pg_temp.tea57()], pg_temp.ord57('shake', x.ice, x.code, x.label)),
  '23514 new row for relation "orders" violates check constraint "orders_shape"',
  format('0057 AC-3: a shake with %s → 23514 orders_shape (all-or-nothing)', x.d))
  from (values (1, 'A:ice1', null, null, 'only ice_id'),
               (2, null, 'e2e-i57-with', null, 'only ice_code'),
               (3, null, null, 'E2E I57 With ice', 'only ice_label'),
               (4, 'A:ice1', 'e2e-i57-with', null, 'ice_id + ice_code (no label)'),
               (5, 'A:ice1', null, 'E2E I57 With ice', 'ice_id + ice_label (no code)'),
               (6, null, 'e2e-i57-with', 'E2E I57 With ice', 'ice_code + ice_label (no id)')) as x(i, ice, code, label, d)
 order by x.i;

-- AC-4 orders_before_insert ice kind (4) ------------------------------------------------------------------------------
select is(pg_temp.try57(array[pg_temp.gv57(), pg_temp.tea57()], pg_temp.ord57('shake', x.ice, 'e2e-i57-x', 'E2E I57 X')),
  '23514 orders: item kind',
  format('0057 AC-4: a shake whose ice_id names %s → 23514 orders: item kind', x.d))
  from (values (1, 'A:shake', 'the center''s shake item'),
               (2, 'A:hot', 'the center''s tea temperature item'),
               (3, 'A:tea', 'the center''s tea flavor item')) as x(i, ice, d)
 order by x.i;
select matches(pg_temp.code57(pg_temp.try57(array[pg_temp.gv57(), pg_temp.tea57()],
                                            pg_temp.ord57('shake', 'B:ice', 'e2e-i57-b-with', 'E2E I57 B With ice'))),
  '^(23503|23514)$',
  '0057 AC-4: a shake at A whose ice_id is B''s shake_ice item is refused (23503 orders_ice_fk or 23514 item kind)');

-- AC-5 orders_before_update freezes the ice snapshot (4) -------------------------------------------------------------
select is(pg_temp.try57(array[pg_temp.gv57(), pg_temp.tea57(), pg_temp.shakeice57()],
                        format('update public.orders set %s where id = %L', x.sets, pg_temp.id57('shake'))),
  '42501 orders: only state, state_changed_at and queued_at may change',
  format('0057 AC-5: UPDATE of %s on a shake with ice → 42501 (identity columns)', x.d))
  from (values (1, format('ice_id = %L', pg_temp.ck('A:ice2')), 'ice_id (to another active ice item)'),
               (2, 'ice_code = ''e2e-i57-other''', 'ice_code'),
               (3, 'ice_label = ''E2E I57 Other''', 'ice_label')) as x(i, sets, d)
 order by x.i;
select is(pg_temp.try57(array[pg_temp.gv57(), pg_temp.tea57(), pg_temp.shakeice57()],
                        format('update public.orders set state = ''cancelled'' where id = %L', pg_temp.id57('shake'))),
  'ok',
  '0057 AC-5: a state change (locked → cancelled) of a shake that holds ice still works');

select * from finish();
rollback;
