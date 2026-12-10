-- 04 step A4 (M1 part 2): the first debit path's DB backstop (D-45). AC-10 (ledger backstop, D-35 extended),
-- AC-2 (one debit per visit). Spec: Data model → M1 ledger changes (Option B), M1 triggers
-- (credit_ledger_reserved_types, create or replace); Test strategy §1.
-- Everything runs as the migration owner (postgres) as raw INSERTs, like 0017: no definer function, no RLS.
-- Rules under test (credit_ledger_reserved_types, spec M1 triggers): a `debit` is allowed only when visit_id is
-- not null, quantity = −1, and a visit with that id and the same membership exists with status 'active' and
-- accepted_at = now() (inserted in this transaction), its membership is active and its center is active; else
-- 22023 'credit_ledger: entry type reserved' (03 message kept, so 0017 l.160 stays green). `refund` → 22023 (05).
-- FK credit_ledger_visit_fk (visit_id, membership_id) → visits (id, membership_id) → 23503; unique index
-- credit_ledger_one_debit_per_visit → 23505; grant / void / opening-balance rows with a visit_id → 23514
-- (credit_ledger_shape). The 03 rules (membership lock, non-negative balance, voids) still fire first (N1: the
-- trigger credit_ledger_before_insert runs before credit_ledger_reserved_types by name).
-- The FK is only reachable with credit_ledger_reserved_types disabled (the trigger refuses an unknown or foreign
-- visit first, 22023); those two cases disable it inside their rolled-back case, as 0017/0019 do for 03.
-- H-4 (I-3): every visit and ledger row is created inside pg_temp.try25, i.e. in a subtransaction that is always
-- rolled back at the end of its case, so no visit (and no pending deferred `visits_complete` event) outlives its
-- case and nothing here forces the deferred check; 0024 owns the visits_complete cases.
-- Fixtures: test-utils/isolation_prelude_03.psql (data only; +91 90000 030xx personas, in-transaction, rolled
-- back; H-1). Wallets used (prelude): M@A 15, MAB@A 0, MAB@B 5, M2@A 3 (paused), SM@A 2, MC@C 11 (C inactive).
-- Tests never touch fixture wallets.
-- Red before A4: every ledger insert here names credit_ledger.visit_id (null or not), so each behaviour case gets
-- 42703 `column "visit_id" of relation "credit_ledger" does not exist` (returned as text by try25, prefixed
-- 'setup failed:' where the insert is in the setup; the file runs to the end), and the catalog checks find no
-- column, FK or index (25 not ok). Guards, green before A4 as well: the two trigger name/order checks at the end.
begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

\ir test-utils/isolation_prelude_03.psql

-- labels for this file's rows (visits / subscription created inside cases; v25:x is never inserted) ------------
insert into pg_temp.iso_fx (label, id) values
  ('v25:1',  '00000000-0000-4000-8000-0000000b2501'),
  ('v25:2',  '00000000-0000-4000-8000-0000000b2502'),
  ('v25:x',  '00000000-0000-4000-8000-0000000b25ff'),
  ('s25:1',  '00000000-0000-4000-8000-0000000e2501');

-- helpers ------------------------------------------------------------------------------------------------------
-- try25(setup[], probe): runs every setup statement, then the probe, all as the owner. Returns the probe's first
-- column as text for a SELECT/WITH ('<null>' when null), 'ok' for any other statement that succeeds, or
-- '<sqlstate> <message>' when the probe fails. A failing setup returns 'setup failed: <sqlstate> <message>'.
-- Everything (setup, probe, a disabled trigger) is rolled back before it returns (H-4).
create function pg_temp.try25(p_setup text[], p_probe text) returns text language plpgsql as $$
declare v text; s text;
begin
  begin
    begin
      foreach s in array coalesce(p_setup, '{}'::text[]) loop
        execute s;
      end loop;
    exception when others then
      v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
      raise exception 'try25 rollback' using errcode = 'WP025';
    end;
    begin
      if p_probe ~* '^\s*(select|with)\M' then
        execute p_probe into v;
        v := coalesce(v, '<null>');
      else
        execute p_probe;
        v := 'ok';
      end if;
    exception when others then
      v := sqlstate || ' ' || sqlerrm;
    end;
    raise exception 'try25 rollback' using errcode = 'WP025';
  exception when sqlstate 'WP025' then
    null;
  end;
  return v;
end $$;

-- visit insert for membership label 'X@C' (prelude m:X@C, user X, center C). p_accepted is an SQL expression;
-- the default now() is the transaction start, i.e. "inserted in this transaction" (spec M1 triggers).
-- 05 contract change #18 (A4, owner-approved 9 Dec): a non-active visit also names its matching end_reason
-- (completed → served, cancelled → staff_cancelled), so 05 M1's visits_end_reason CHECK holds and l.172 still
-- reaches the debit rule (22023); an active visit names no end_reason (insert text unchanged for it).
create function pg_temp.v25(p_visit text, p_m text, p_token int default 1, p_status text default 'active',
                            p_accepted text default 'now()') returns text language sql stable as $$
  select format('insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, status, '
                'ended_at%s, accepted_at, request_id) values (%L, %L, %L, %L, ''2026-12-06'', %s, %L, %s%s, %s, gen_random_uuid())',
                case when p_status = 'active' then '' else ', end_reason' end,
                pg_temp.fx(p_visit), pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)),
                pg_temp.fx(split_part(p_m, '@', 2)), p_token, p_status,
                case when p_status = 'active' then 'null' else 'now()' end,
                case p_status when 'active' then '' when 'completed' then ', ''served''' else ', ''staff_cancelled''' end,
                p_accepted)
$$;

-- ledger row for membership label 'X@C' with an explicit visit_id (p_visit null → visit_id null). Optional
-- subscription / voided entry / order_ref labels for the shape cases.
create function pg_temp.le25(p_m text, p_type text, p_qty int, p_visit text, p_sub text default null,
                             p_voids text default null, p_ref text default null) returns text language sql stable as $$
  select format('insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, '
                'subscription_id, voids_entry_id, order_ref, visit_id) values (%L, %L, %L, %L, %s, %L, %L, %L, %L)',
                pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx(split_part(p_m, '@', 2)),
                p_type, p_qty,
                case when p_sub is null then null else pg_temp.fx(p_sub) end,
                case when p_voids is null then null else pg_temp.fx(p_voids) end,
                p_ref,
                case when p_visit is null then null else pg_temp.fx(p_visit) end)
$$;

-- subscription s25:1 at M@A (order E2E-T25-0001, 2 credits), for the grant shape cases
create function pg_temp.sub25() returns text language sql stable as $$
  select format('insert into public.subscriptions (id, membership_id, user_id, center_id, order_ref, credits, created_by) '
                'values (%L, %L, %L, %L, ''E2E-T25-0001'', 2, %L)',
                pg_temp.fx('s25:1'), pg_temp.fx('m:M@A'), pg_temp.fx('M'), pg_temp.fx('A'), pg_temp.fx('CA'))
$$;

create temp table t25_msg (k text primary key, v text not null);
insert into pg_temp.t25_msg (k, v) values
  ('reserved', '22023 credit_ledger: entry type reserved'),
  ('shape',    '23514 new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"'),
  ('fk',       '23503 insert or update on table "credit_ledger" violates foreign key constraint "credit_ledger_visit_fk"'),
  ('one',      '23505 duplicate key value violates unique constraint "credit_ledger_one_debit_per_visit"'),
  ('negative', '23514 credit_ledger: would_go_negative');
create function pg_temp.m25(p_k text) returns text language sql stable as $$
  select v from pg_temp.t25_msg where k = p_k
$$;

-- schema (4): column, FK, one-debit index -----------------------------------------------------------------------
select col_type_is('public', 'credit_ledger', 'visit_id', 'uuid', 'credit_ledger.visit_id exists and is uuid');
select col_is_null('public', 'credit_ledger', 'visit_id', 'credit_ledger.visit_id is nullable (03 rows keep null)');
select is(
  (select format('%s → %s (%s) on delete %s',
                 (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k(n, ord)
                    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n),
                 c.confrelid::regclass,
                 (select array_agg(a.attname::text order by k.ord) from unnest(c.confkey) with ordinality k(n, ord)
                    join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n),
                 c.confdeltype)
     from pg_constraint c
    where c.conrelid = 'public.credit_ledger'::regclass and c.conname = 'credit_ledger_visit_fk' and c.contype = 'f'),
  '{visit_id,membership_id} → visits ({id,membership_id}) on delete r',
  'credit_ledger_visit_fk: (visit_id, membership_id) → visits (id, membership_id) ON DELETE RESTRICT');
select is(
  (select format('unique=%s cols=%s pred=%s', i.indisunique,
                 (select array_agg(a.attname::text) from unnest(i.indkey::int2[]) k(n)
                    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.n),
                 regexp_replace(pg_get_expr(i.indpred, i.indrelid), '::(public\.)?ledger_entry_type', '', 'g'))
     from pg_index i
    where i.indexrelid = to_regclass('public.credit_ledger_one_debit_per_visit')),
  'unique=t cols={visit_id} pred=(entry_type = ''debit'')',
  'credit_ledger_one_debit_per_visit: unique (visit_id) where entry_type = debit');

-- control (2): the accepted debit path, so every refusal below is not vacuous -------------------------------------
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A')], pg_temp.le25('M@A', 'debit', -1, 'v25:1')),
  'ok', 'control: debit −1 for an active visit inserted in this transaction (active membership, active center) is accepted');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A'), pg_temp.le25('M@A', 'debit', -1, 'v25:1')],
    format('select (select coalesce(sum(quantity), 0) from public.credit_ledger where membership_id = %L)::text || ''/'' || '
           '(select count(*) from public.credit_ledger where visit_id = %L and entry_type = ''debit'' and quantity = -1)',
           pg_temp.fx('m:M@A'), pg_temp.fx('v25:1'))),
  '14/1', 'control: after that debit M@A balance = SUM = 15 − 1 = 14 and exactly one −1 debit references the visit');

-- AC-10 debit refusals → 22023 'credit_ledger: entry type reserved' (8) ------------------------------------------
select is(
  pg_temp.try25(null, pg_temp.le25('M@A', 'debit', -1, null)),
  pg_temp.m25('reserved'), 'AC-10: debit −1 with a null visit_id → 22023 entry type reserved (guard: also 03 behaviour)');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A', 1, 'active', 'now() - interval ''1 hour''')],
                pg_temp.le25('M@A', 'debit', -1, 'v25:1')),
  pg_temp.m25('reserved'), 'AC-10: debit −1 for a visit accepted in an earlier transaction (accepted_at < now()) → 22023');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A')], pg_temp.le25('SM@A', 'debit', -1, 'v25:1')),
  pg_temp.m25('reserved'), 'AC-10: debit −1 on SM@A for M@A''s visit (other membership) → 22023');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A')], pg_temp.le25('M@A', 'debit', -2, 'v25:1')),
  pg_temp.m25('reserved'), 'AC-10: debit −2 for an active visit of this transaction → 22023');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M2@A')], pg_temp.le25('M2@A', 'debit', -1, 'v25:1')),
  pg_temp.m25('reserved'), 'AC-10: debit −1 on a paused membership (M2@A, balance 3) → 22023');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'MC@C')], pg_temp.le25('MC@C', 'debit', -1, 'v25:1')),
  pg_temp.m25('reserved'), 'AC-10: debit −1 at an inactive center (MC@C, balance 11) → 22023');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A', 1, 'completed')], pg_temp.le25('M@A', 'debit', -1, 'v25:1')),
  pg_temp.m25('reserved'), 'AC-10: debit −1 for a visit of this transaction that is not active (completed) → 22023');
select is(
  pg_temp.try25(null, pg_temp.le25('M@A', 'debit', -1, 'v25:x')),
  pg_temp.m25('reserved'), 'AC-10: debit −1 for an unknown visit_id → 22023 (the trigger finds no such visit before the FK)');

-- AC-10 FK backstop (2): with credit_ledger_reserved_types disabled in the case, the FK refuses → 23503 ----------
select is(
  pg_temp.try25(array['alter table public.credit_ledger disable trigger credit_ledger_reserved_types'],
                pg_temp.le25('M@A', 'debit', -1, 'v25:x')),
  pg_temp.m25('fk'), 'AC-10: debit −1 with an unknown visit_id (reserved trigger disabled) → 23503 credit_ledger_visit_fk');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A'),
                      'alter table public.credit_ledger disable trigger credit_ledger_reserved_types'],
                pg_temp.le25('SM@A', 'debit', -1, 'v25:1')),
  pg_temp.m25('fk'), 'AC-10: debit −1 on SM@A naming M@A''s visit (reserved trigger disabled) → 23503 credit_ledger_visit_fk');

-- AC-10 / AC-2 one debit per visit (1) -----------------------------------------------------------------------------
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A'), pg_temp.le25('M@A', 'debit', -1, 'v25:1')],
                pg_temp.le25('M@A', 'debit', -1, 'v25:1')),
  pg_temp.m25('one'), 'AC-10: a second debit −1 for the same visit → 23505 credit_ledger_one_debit_per_visit');

-- AC-10 refund still reserved for 05 (2) --------------------------------------------------------------------------
select is(
  pg_temp.try25(null, pg_temp.le25('M@A', 'refund', 1, null)),
  pg_temp.m25('reserved'), 'AC-10: refund +1 with a null visit_id → 22023 (guard: also 03 behaviour)');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A')], pg_temp.le25('M@A', 'refund', 1, 'v25:1')),
  pg_temp.m25('reserved'), 'AC-10: refund +1 naming an active visit of this transaction → 22023');

-- AC-10 shape: grant / void / opening-balance rows with a visit_id → 23514 credit_ledger_shape (5) ---------------
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A'), pg_temp.sub25()],
                pg_temp.le25('M@A', 'grant', 2, 'v25:1', 's25:1', null, 'E2E-T25-0001')),
  pg_temp.m25('shape'), 'AC-10: grant +2 with a visit_id → 23514 credit_ledger_shape');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'MAB@B')],
                pg_temp.le25('MAB@B', 'grant_void', -5, 'v25:1', 's:MAB@B', 'e:MAB@B:g')),
  pg_temp.m25('shape'), 'AC-10: whole grant_void −5 with a visit_id → 23514 credit_ledger_shape');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'SM@A')], pg_temp.le25('SM@A', 'opening_balance', 1, 'v25:1')),
  pg_temp.m25('shape'), 'AC-10: opening_balance +1 with a visit_id → 23514 credit_ledger_shape');
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'M@A')],
                pg_temp.le25('M@A', 'opening_balance_void', -10, 'v25:1', null, 'e:M@A:ob')),
  pg_temp.m25('shape'), 'AC-10: whole opening_balance_void −10 with a visit_id → 23514 credit_ledger_shape');
select is(
  pg_temp.try25(array[pg_temp.sub25(),
                      pg_temp.le25('M@A', 'grant', 2, null, 's25:1', null, 'E2E-T25-0001'),
                      pg_temp.le25('MAB@B', 'grant_void', -5, null, 's:MAB@B', 'e:MAB@B:g'),
                      pg_temp.le25('SM@A', 'opening_balance', 1, null)],
                pg_temp.le25('M@A', 'opening_balance_void', -10, null, null, 'e:M@A:ob')),
  'ok', 'control: the same four rows with a null visit_id are accepted (the 23514 above comes from visit_id)');

-- AC-10: the 03 rules still fire first (1) ------------------------------------------------------------------------
select is(
  pg_temp.try25(array[pg_temp.v25('v25:1', 'MAB@A')], pg_temp.le25('MAB@A', 'debit', -1, 'v25:1')),
  pg_temp.m25('negative'),
  'AC-10: debit −1 on an empty wallet (MAB@A, 0) for a valid visit → 23514 would_go_negative (balance rule first, N1)');

-- AC-10: the trigger and its function keep their 03 names and order (2) ------------------------------------------
select is(
  array(select t.tgname::text from pg_trigger t
         where t.tgrelid = 'public.credit_ledger'::regclass and not t.tgisinternal and t.tgtype & 4 = 4 and t.tgtype & 2 = 2
         order by t.tgname::text collate "C"),
  array['credit_ledger_before_insert', 'credit_ledger_reserved_types'],
  'credit_ledger INSERT triggers are still exactly before_insert then reserved_types (create or replace, N1)');
select is(
  (select t.tgfoid::regproc::text from pg_trigger t
    where t.tgrelid = 'public.credit_ledger'::regclass and t.tgname = 'credit_ledger_reserved_types'),
  'private.credit_ledger_reserved_types',
  'credit_ledger_reserved_types still runs private.credit_ledger_reserved_types()');

select * from finish();
rollback;
