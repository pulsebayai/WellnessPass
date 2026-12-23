-- 05 step A4 (M1 part 1): the order/visit state machine and visit end columns, as the migration owner (H-4).
-- Spec: Data model → "M1 types, columns, constraints, indexes" (visit_end_reason, visits.end_reason +
-- visits_end_reason, order timestamps + the six order constraints), "M1 trigger functions" (orders_before_insert,
-- orders_before_update, visits_before_update create-or-replaced; new private.visit_state_check behind the deferred
-- constraint triggers orders_state_consistent / visits_state_consistent); AC-13 (state backstop), AC-2 (shake
-- unlock backstop), AC-24 (wait metrics); D-58 (per-state timestamps, set by trigger only).
-- Raw UPDATEs/INSERTs as owner (bypasses RLS, holds every privilege): the rules live in the DB, not in a function.
-- H-4: every visit/order is created inside pg_temp.try33, a subtransaction that is always rolled back at the end
-- of its case, so no row, no pending deferred event (visits_complete, *_state_consistent), no disabled trigger and
-- no constraint mode outlives its case. Deferred checks are forced per case with
--   set constraints public.visits_state_consistent, public.orders_state_consistent immediate
-- (the visits_complete check stays deferred and is rolled back with the case; every base visit is complete anyway).
-- Fixtures: test-utils/isolation_prelude_04.psql (03 personas M@A balance 15 and SM@A balance 2, centers A/B;
-- +91 90000 030xx, in-transaction, rolled back; H-1); seed04() is NOT called. Menu rows e2e-t33-* at A (top level).
-- Tests never touch fixture wallets.
-- Red before A4 (tester A-3): has_column / has_type are not ok (2 lines), then the first end_reason case aborts the
-- file with 42703 `column "end_reason" of relation "visits" does not exist` (try33 re-raises a missing
-- relation/type/function/column/constraint: structural red). Nothing else in the file can pass on 04 anyway
-- (04 allows any state UPDATE, has no order timestamps and no deferred state check).
begin;
create extension if not exists pgtap with schema extensions;
select plan(159);

\ir test-utils/isolation_prelude_04.psql

-- 11 A5 (E-1; spec M2 Part 4 orders_before_update, AC-1, AC-5): `ready` joins the edge table (tea and shake
-- preparing → ready → served, ready → cancelled); `queued → preparing` (start) must set an owner (orders: owner
-- required), so every walk and the queued → preparing probe set a synthetic owner (gen_random_uuid(), no FK); every
-- other probe keeps the owner, so a same-state update stays refused (the takeover update is 0063's). Paths and the
-- consistency matrix walk through `ready`; four `ready` shapes are added (AC-5). Plan 131 → 159 (+24 edges, +4 shapes).

-- (1)–(2) schema: the new column and type (first lines of the file: before A4 these are the not-ok lines) -------
select has_column('public', 'visits', 'end_reason', 'visits.end_reason exists (05 M1)');
select has_type('public', 'visit_end_reason', 'type public.visit_end_reason exists (05 M1)');

-- labels for this file's rows ---------------------------------------------------------------------------------------
insert into pg_temp.iso_fx (label, id) values
  ('mi33:tea',      '00000000-0000-4000-8000-0000000a3301'),
  ('mi33:hot',      '00000000-0000-4000-8000-0000000a3302'),
  ('mi33:shake',    '00000000-0000-4000-8000-0000000a3303'),
  ('v33:1',         '00000000-0000-4000-8000-0000000b3301'),
  ('v33:1:tea',     '00000000-0000-4000-8000-0000000b3311'),
  ('v33:1:shake',   '00000000-0000-4000-8000-0000000b3312'),
  ('v33:2',         '00000000-0000-4000-8000-0000000b3302'),
  ('v33:2:tea',     '00000000-0000-4000-8000-0000000b3321'),
  ('v33:2:shake',   '00000000-0000-4000-8000-0000000b3322');

-- menu at A (top level, owner; queues no deferred event)
insert into public.menu_items (id, center_id, kind, code, label, sort_order) values
  (pg_temp.fx('mi33:tea'),   pg_temp.fx('A'), 'tea_flavor',      'e2e-t33-ginger',  'E2E T33 Ginger',  1),
  (pg_temp.fx('mi33:hot'),   pg_temp.fx('A'), 'tea_temperature', 'e2e-t33-hot',     'E2E T33 Hot',     1),
  (pg_temp.fx('mi33:shake'), pg_temp.fx('A'), 'shake',           'e2e-t33-vanilla', 'E2E T33 Vanilla', 1);

-- helpers ------------------------------------------------------------------------------------------------------
-- try33(setup[], probe): runs every setup statement, then the probe, all as the owner, in a subtransaction that is
-- always rolled back (H-4). Returns the probe's first column as text for a SELECT/WITH ('<null>' when null), 'ok'
-- for any other statement that succeeds, '<sqlstate> <message>' when the probe fails, 'setup failed: <sqlstate>
-- <message>' when a setup statement fails. A missing relation/function/type/column/constraint (42P01, 42883,
-- 42704, 42703) in the setup or the probe is re-raised: it aborts the file (structural red, never a pass).
create function pg_temp.try33(p_setup text[], p_probe text) returns text language plpgsql as $$
declare v text; s text;
begin
  begin
    begin
      foreach s in array coalesce(p_setup, '{}'::text[]) loop
        execute s;
      end loop;
    exception
      when undefined_table or undefined_function or undefined_object or undefined_column then raise;
      when others then
        v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
        raise exception 'try33 rollback' using errcode = 'WP033';
    end;
    begin
      if p_probe ~* '^\s*(select|with)\M' then
        execute p_probe into v;
        v := coalesce(v, '<null>');
      else
        execute p_probe;
        v := 'ok';
      end if;
    exception
      when undefined_table or undefined_function or undefined_object or undefined_column then raise;
      when others then
        v := sqlstate || ' ' || sqlerrm;
    end;
    raise exception 'try33 rollback' using errcode = 'WP033';
  exception when sqlstate 'WP033' then
    null;
  end;
  return v;
end $$;

-- base33(visit, membership 'X@A', token): one complete 04 visit at A (visit active, tea queued, shake locked, −1
-- debit of its own membership, all in this transaction). Orders are labelled '<visit>:tea' / '<visit>:shake'.
create function pg_temp.base33(p_v text default 'v33:1', p_m text default 'M@A', p_tok int default 1)
returns text[] language sql stable as $$
  select array[
    format('insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, request_id) '
           'values (%L, %L, %L, %L, ''2026-12-09'', %s, gen_random_uuid())',
           pg_temp.fx(p_v), pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'), p_tok),
    format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
           'temperature_id, temperature_code, temperature_label) values (%L, %L, %L, %L, ''tea'', ''queued'', %L, '
           '''e2e-t33-ginger'', ''E2E T33 Ginger'', %L, ''e2e-t33-hot'', ''E2E T33 Hot'')',
           pg_temp.fx(p_v || ':tea'), pg_temp.fx(p_v), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'),
           pg_temp.fx('mi33:tea'), pg_temp.fx('mi33:hot')),
    format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label) '
           'values (%L, %L, %L, %L, ''shake'', ''locked'', %L, ''e2e-t33-vanilla'', ''E2E T33 Vanilla'')',
           pg_temp.fx(p_v || ':shake'), pg_temp.fx(p_v), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'),
           pg_temp.fx('mi33:shake')),
    format('insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id) '
           'values (%L, %L, %L, ''debit'', -1, %L)',
           pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'), pg_temp.fx(p_v))]
$$;

-- st33(order label, states[]): one UPDATE of the order's state per element, in order ({} → no statement); a step
-- into `preparing` is the start and sets a synthetic owner (11 A5)
create function pg_temp.st33(p_o text, p_states text[]) returns text[] language sql stable as $$
  select array(select format('update public.orders set state = %L%s where id = %L', s,
                             case when s = 'preparing' then ', owner_id = gen_random_uuid()' else '' end, pg_temp.fx(p_o))
                 from unnest(p_states) with ordinality as x(s, i) order by i)
$$;

-- vu33(status, end_reason): UPDATE of v33:1's status and end_reason (end_reason null → NULL)
create function pg_temp.vu33(p_status text, p_reason text) returns text language sql stable as $$
  select format('update public.visits set status = %L, end_reason = %L where id = %L', p_status, p_reason, pg_temp.fx('v33:1'))
$$;

-- the forced deferred state check (AC-13: "at commit")
create temp table t33_c (k text primary key, v text not null);
insert into pg_temp.t33_c values
  -- immediate forces the pending checks now; deferred restores the mode, because a SET CONSTRAINTS that succeeds
  -- inside try33's inner block outlives the case's rollback (the subcommit drops the saved mode)
  ('force',    'set constraints public.visits_state_consistent, public.orders_state_consistent immediate; '
               'set constraints public.visits_state_consistent, public.orders_state_consistent deferred'),
  ('mismatch', '23514 visits: state mismatch'),
  ('edge',     '23514 orders: invalid transition'),
  ('status',   '23514 visits: invalid status change'),
  ('reason',   '23514 new row for relation "visits" violates check constraint "visits_end_reason"');
create function pg_temp.c33(p_k text) returns text language sql stable as $$
  select v from pg_temp.t33_c where k = p_k
$$;

-- paths from the inserted state to each state, through allowed edges only (spec M1 orders_before_update)
create temp table t33_path (kind text, ord int, state text, path text[], primary key (kind, state));
insert into pg_temp.t33_path values
  ('tea',   1, 'queued',    '{}'),
  ('tea',   2, 'preparing', '{preparing}'),
  ('tea',   3, 'ready',     '{preparing,ready}'),
  ('tea',   4, 'served',    '{preparing,ready,served}'),
  ('tea',   5, 'completed', '{preparing,ready,served,completed}'),
  ('tea',   6, 'cancelled', '{cancelled}'),
  ('shake', 1, 'locked',    '{}'),
  ('shake', 2, 'queued',    '{queued}'),
  ('shake', 3, 'preparing', '{queued,preparing}'),
  ('shake', 4, 'ready',     '{queued,preparing,ready}'),
  ('shake', 5, 'served',    '{queued,preparing,ready,served}'),
  ('shake', 6, 'cancelled', '{cancelled}');
-- the edge table (11 spec M2 Part 4 orders_before_update (2)); anything else, the same state without an owner change
-- included, is refused
create temp table t33_allowed (kind text, src text, dst text, primary key (kind, src, dst));
insert into pg_temp.t33_allowed values
  ('tea', 'queued', 'preparing'), ('tea', 'preparing', 'ready'), ('tea', 'ready', 'served'), ('tea', 'served', 'completed'),
  ('tea', 'queued', 'cancelled'), ('tea', 'preparing', 'cancelled'), ('tea', 'ready', 'cancelled'),
  ('shake', 'locked', 'queued'), ('shake', 'queued', 'preparing'), ('shake', 'preparing', 'ready'), ('shake', 'ready', 'served'),
  ('shake', 'locked', 'cancelled'), ('shake', 'queued', 'cancelled'), ('shake', 'preparing', 'cancelled'),
  ('shake', 'ready', 'cancelled');

-- (3)–(14) visits_end_reason CHECK on INSERT (12): status × end_reason; ended_at matches the status ---------------
-- first end_reason reference: before A4 the file aborts here with 42703
select is(
  pg_temp.try33(null,
    format('insert into public.visits (membership_id, user_id, center_id, service_day, token_no, status, ended_at, '
           'end_reason, request_id) values (%L, %L, %L, ''2026-12-09'', 1, %L, %s, %L, gen_random_uuid())',
           pg_temp.fx('m:M@A'), pg_temp.fx('M'), pg_temp.fx('A'), st,
           case when st = 'active' then 'null' else 'now()' end, er)),
  case when (st, coalesce(er, '-')) in (('active', '-'), ('completed', 'served'), ('cancelled', 'staff_cancelled'),
                                        ('cancelled', 'day_closed'))
       then 'ok' else pg_temp.c33('reason') end,
  format('visits_end_reason: INSERT status %s with end_reason %s → %s', st, coalesce(er, 'null'),
         case when (st, coalesce(er, '-')) in (('active', '-'), ('completed', 'served'), ('cancelled', 'staff_cancelled'),
                                               ('cancelled', 'day_closed'))
              then 'accepted' else '23514' end))
  from unnest(array['active', 'completed', 'cancelled']) with ordinality as a(st, si)
 cross join unnest(array[null, 'served', 'staff_cancelled', 'day_closed']) with ordinality as b(er, ei)
 order by si, ei;

-- (15)–(16) the two deferred constraint triggers (catalog) --------------------------------------------------------
select is(
  (select format('%s|deferrable=%s|initially_deferred=%s|tgtype=%s|constraint=%s|enabled=%s',
                 t.tgfoid::regproc, t.tgdeferrable, t.tginitdeferred, t.tgtype, t.tgconstraint <> 0, t.tgenabled)
     from pg_trigger t
    where t.tgrelid = ('public.' || r)::regclass and t.tgname = n),
  'private.visit_state_check|deferrable=t|initially_deferred=t|tgtype=17|constraint=t|enabled=O',
  format('%s: constraint trigger AFTER UPDATE ON %s FOR EACH ROW, DEFERRABLE INITIALLY DEFERRED, runs private.visit_state_check()', n, r))
  from (values (1, 'orders', 'orders_state_consistent'), (2, 'visits', 'visits_state_consistent')) as x(i, r, n)
 order by i;

-- (17)–(100) AC-13 / 11 AC-1 order edges (84): every (kind, from, to) over the 7-value order_state enum. Allowed edges
-- pass the row trigger ('ok'); every other one, the same state included (e.g. served→preparing, tea queued→served,
-- queued→ready, preparing→served, shake locked→preparing, tea →locked, shake →completed), → 23514 'orders: invalid
-- transition'. Only the queued → preparing probe (the start) sets an owner; every other probe keeps the owner.
select is(
  pg_temp.try33(pg_temp.base33() || pg_temp.st33('v33:1:' || p.kind, p.path),
                format('update public.orders set state = %L%s where id = %L', d.st,
                       case when p.state = 'queued' and d.st = 'preparing' then ', owner_id = gen_random_uuid()' else '' end,
                       pg_temp.fx('v33:1:' || p.kind))),
  case when exists (select 1 from pg_temp.t33_allowed a where a.kind = p.kind and a.src = p.state and a.dst = d.st)
       then 'ok' else pg_temp.c33('edge') end,
  format('AC-13 %s %s → %s: %s', p.kind, p.state, d.st,
         case when exists (select 1 from pg_temp.t33_allowed a where a.kind = p.kind and a.src = p.state and a.dst = d.st)
              then 'allowed edge passes the row trigger' else '23514 orders: invalid transition' end))
  from pg_temp.t33_path p
 cross join unnest(array['locked', 'queued', 'preparing', 'ready', 'served', 'completed', 'cancelled']) with ordinality as d(st, di)
 order by case p.kind when 'tea' then 1 else 2 end, p.ord, d.di;

-- (77)–(95) visits_before_update + visits_end_reason on UPDATE (19) ------------------------------------------------
-- allowed status changes (3)
select is(pg_temp.try33(pg_temp.base33(), pg_temp.vu33('completed', 'served')), 'ok',
  'AC-13 visit active → completed (end_reason served) passes the row trigger');
select is(pg_temp.try33(pg_temp.base33(), pg_temp.vu33('cancelled', 'staff_cancelled')), 'ok',
  'AC-13 visit active → cancelled (end_reason staff_cancelled) passes the row trigger');
select is(pg_temp.try33(pg_temp.base33(), pg_temp.vu33('cancelled', 'day_closed')), 'ok',
  'AC-13 visit active → cancelled (end_reason day_closed) passes the row trigger');
-- any other status change (4) → 23514 'visits: invalid status change'
select is(pg_temp.try33(pg_temp.base33() || pg_temp.vu33('completed', 'served'), pg_temp.vu33('active', null)),
  pg_temp.c33('status'), 'AC-13 visit completed → active → 23514 visits: invalid status change');
select is(pg_temp.try33(pg_temp.base33() || pg_temp.vu33('completed', 'served'), pg_temp.vu33('cancelled', 'staff_cancelled')),
  pg_temp.c33('status'), 'AC-13 visit completed → cancelled → 23514 visits: invalid status change');
select is(pg_temp.try33(pg_temp.base33() || pg_temp.vu33('cancelled', 'staff_cancelled'), pg_temp.vu33('active', null)),
  pg_temp.c33('status'), 'AC-13 visit cancelled → active → 23514 visits: invalid status change');
select is(pg_temp.try33(pg_temp.base33() || pg_temp.vu33('cancelled', 'staff_cancelled'), pg_temp.vu33('completed', 'served')),
  pg_temp.c33('status'), 'AC-13 visit cancelled → completed → 23514 visits: invalid status change');
-- end_reason changed while status is unchanged (3) → 23514 'visits: invalid status change' (row trigger, before
-- the CHECK)
select is(pg_temp.try33(pg_temp.base33() || pg_temp.vu33('cancelled', 'staff_cancelled'), pg_temp.vu33('cancelled', 'day_closed')),
  pg_temp.c33('status'), 'AC-13 cancelled visit: end_reason staff_cancelled → day_closed (status unchanged) → 23514 invalid status change');
select is(pg_temp.try33(pg_temp.base33() || pg_temp.vu33('completed', 'served'), pg_temp.vu33('completed', null)),
  pg_temp.c33('status'), 'AC-13 completed visit: end_reason served → null (status unchanged) → 23514 invalid status change');
select is(pg_temp.try33(pg_temp.base33(), pg_temp.vu33('active', 'served')),
  pg_temp.c33('status'), 'AC-13 active visit: end_reason null → served (status unchanged) → 23514 invalid status change');
-- mismatched end_reason on an allowed status change (4) → 23514 visits_end_reason CHECK
select is(pg_temp.try33(pg_temp.base33(), pg_temp.vu33('completed', 'staff_cancelled')),
  pg_temp.c33('reason'), 'AC-13 visit active → completed with end_reason staff_cancelled → 23514 visits_end_reason');
select is(pg_temp.try33(pg_temp.base33(), pg_temp.vu33('completed', null)),
  pg_temp.c33('reason'), 'AC-13 visit active → completed without end_reason → 23514 visits_end_reason');
select is(pg_temp.try33(pg_temp.base33(), pg_temp.vu33('cancelled', 'served')),
  pg_temp.c33('reason'), 'AC-13 visit active → cancelled with end_reason served → 23514 visits_end_reason');
select is(pg_temp.try33(pg_temp.base33(), pg_temp.vu33('cancelled', null)),
  pg_temp.c33('reason'), 'AC-13 visit active → cancelled without end_reason → 23514 visits_end_reason');
-- ended_at is the server's (3)
select is(
  pg_temp.try33(pg_temp.base33(),
    format('with u as (update public.visits set status = ''completed'', end_reason = ''served'', '
           'ended_at = ''2000-01-01T00:00:00Z'' where id = %L returning ended_at) select (ended_at = now())::text from u',
           pg_temp.fx('v33:1'))),
  'true', 'visits_before_update: a status change sets ended_at = now() (a supplied older value is overwritten)');
select is(
  pg_temp.try33(pg_temp.base33(),
    format('with u as (update public.visits set ended_at = now() where id = %L returning ended_at, status) '
           'select (ended_at is null and status = ''active'')::text from u', pg_temp.fx('v33:1'))),
  'true', 'visits_before_update: status unchanged (active) → ended_at kept (a supplied value is ignored)');
select is(
  pg_temp.try33(pg_temp.base33() || pg_temp.vu33('completed', 'served'),
    format('with u as (update public.visits set ended_at = ''2000-01-01T00:00:00Z'' where id = %L returning ended_at, end_reason) '
           'select (ended_at = now() and end_reason = ''served'')::text from u', pg_temp.fx('v33:1'))),
  'true', 'visits_before_update: status unchanged (completed) → ended_at and end_reason kept');
-- identity messages (2): visits message updated by 05; orders message unchanged; identity is checked first
select is(
  pg_temp.try33(pg_temp.base33(), format('update public.visits set token_no = 9 where id = %L', pg_temp.fx('v33:1'))),
  '42501 visits: only status, ended_at and end_reason may change',
  'visits_before_update: owner UPDATE of token_no → 42501 visits: only status, ended_at and end_reason may change');
select is(
  pg_temp.try33(pg_temp.base33(), format('update public.orders set item_code = ''e2e-t33-other'' where id = %L', pg_temp.fx('v33:1:tea'))),
  '42501 orders: only state, state_changed_at and queued_at may change',
  'orders_before_update: owner UPDATE of item_code (state unchanged) → 42501 identity message (identity check before the edge check)');

-- (96)–(104) D-58 per-state timestamps, set by trigger only (9) ---------------------------------------------------
-- insert nulls the four (2)
select is(
  pg_temp.try33(array[(pg_temp.base33())[1]],
    format('with i as (insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
           'temperature_id, temperature_code, temperature_label, preparing_at, served_at, completed_at, cancelled_at) '
           'values (%L, %L, %L, %L, ''tea'', ''queued'', %L, ''e2e-t33-ginger'', ''E2E T33 Ginger'', %L, ''e2e-t33-hot'', '
           '''E2E T33 Hot'', now(), now(), now(), now()) returning *) '
           'select (preparing_at is null and served_at is null and completed_at is null and cancelled_at is null '
           'and queued_at = now())::text from i',
           pg_temp.fx('v33:1:tea'), pg_temp.fx('v33:1'), pg_temp.fx('M'), pg_temp.fx('A'), pg_temp.fx('mi33:tea'),
           pg_temp.fx('mi33:hot'))),
  'true', 'orders_before_insert: a tea insert nulls preparing_at, served_at, completed_at, cancelled_at (supplied values dropped)');
select is(
  pg_temp.try33(array[(pg_temp.base33())[1]],
    format('with i as (insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
           'preparing_at, served_at, completed_at, cancelled_at) '
           'values (%L, %L, %L, %L, ''shake'', ''locked'', %L, ''e2e-t33-vanilla'', ''E2E T33 Vanilla'', now(), now(), now(), now()) '
           'returning *) select (preparing_at is null and served_at is null and completed_at is null and cancelled_at is null '
           'and queued_at is null)::text from i',
           pg_temp.fx('v33:1:shake'), pg_temp.fx('v33:1'), pg_temp.fx('M'), pg_temp.fx('A'), pg_temp.fx('mi33:shake'))),
  'true', 'orders_before_insert: a shake insert nulls the four timestamps (and queued_at)');
-- values supplied in an UPDATE are overwritten (1)
select is(
  pg_temp.try33(pg_temp.base33(),
    format('with u as (update public.orders set state = ''preparing'', owner_id = gen_random_uuid(), queued_at = ''2000-01-01T00:00:00Z'', '
           'preparing_at = ''2000-01-01T00:00:00Z'', served_at = ''2000-01-01T00:00:00Z'', completed_at = ''2000-01-01T00:00:00Z'', '
           'cancelled_at = ''2000-01-01T00:00:00Z'', state_changed_at = ''2000-01-01T00:00:00Z'' where id = %L returning *) '
           'select format(''%%s|%%s|%%s|%%s|%%s|%%s'', queued_at = now(), preparing_at = now(), served_at is null, '
           'completed_at is null, cancelled_at is null, state_changed_at = now()) from u', pg_temp.fx('v33:1:tea'))),
  't|t|t|t|t|t',
  'orders_before_update: supplied timestamps are overwritten (queued_at kept, preparing_at = now(), others null, state_changed_at = now())');
-- each state sets its own column (4)
select is(
  pg_temp.try33(pg_temp.base33() || pg_temp.st33('v33:1:tea', '{preparing,ready,served,completed}'),
    format('select format(''%%s|%%s|%%s|%%s|%%s|%%s'', queued_at = now(), preparing_at = now(), served_at = now(), '
           'completed_at = now(), cancelled_at is null, state_changed_at = now()) from public.orders where id = %L',
           pg_temp.fx('v33:1:tea'))),
  't|t|t|t|t|t',
  'D-58 tea walked to completed: queued_at, preparing_at, served_at, completed_at = now(); cancelled_at null');
select is(
  pg_temp.try33(pg_temp.base33() || pg_temp.st33('v33:1:shake', '{queued,preparing,ready,served}'),
    format('select format(''%%s|%%s|%%s|%%s|%%s|%%s'', queued_at = now(), preparing_at = now(), served_at = now(), '
           'completed_at is null, cancelled_at is null, state_changed_at = now()) from public.orders where id = %L',
           pg_temp.fx('v33:1:shake'))),
  't|t|t|t|t|t',
  'D-58 shake unlocked and walked to served: queued_at (unlock), preparing_at, served_at = now(); completed_at, cancelled_at null');
select is(
  pg_temp.try33(pg_temp.base33() || pg_temp.st33('v33:1:tea', '{preparing,cancelled}'),
    format('select format(''%%s|%%s|%%s|%%s'', preparing_at = now(), cancelled_at = now(), served_at is null, '
           'completed_at is null) from public.orders where id = %L', pg_temp.fx('v33:1:tea'))),
  't|t|t|t',
  'D-58 tea preparing → cancelled: cancelled_at = now(), preparing_at kept, served_at and completed_at null');
select is(
  pg_temp.try33(pg_temp.base33() || pg_temp.st33('v33:1:shake', '{cancelled}'),
    format('select format(''%%s|%%s|%%s'', queued_at is null, cancelled_at = now(), preparing_at is null) '
           'from public.orders where id = %L', pg_temp.fx('v33:1:shake'))),
  't|t|t',
  'D-58 shake locked → cancelled: cancelled_at = now(), queued_at stays null (never queued)');
-- a set timestamp never changes (2): preparing_at is planted as 2000-01-01 with orders_before_update disabled
-- (inside the case; the pending orders_state_consistent event is fired first so the trigger can be re-enabled),
-- then the next real transition keeps it
create temp table t33_plant (setup text[] not null);
insert into pg_temp.t33_plant
select pg_temp.base33() || array[
  'alter table public.orders disable trigger orders_before_update',
  format('update public.orders set state = ''preparing'', owner_id = gen_random_uuid(), owner_since = now(), '
         'preparing_at = ''2000-01-01T00:00:00Z'', state_changed_at = ''2000-01-01T00:00:00Z'' where id = %L',
         pg_temp.fx('v33:1:tea')),
  'set constraints public.orders_state_consistent immediate',
  'alter table public.orders enable trigger orders_before_update',
  'set constraints public.orders_state_consistent deferred'];
select is(
  pg_temp.try33((select setup from pg_temp.t33_plant),
    format('with u as (update public.orders set state = ''ready'' where id = %L returning *) '
           'select format(''%%s|%%s'', preparing_at = ''2000-01-01T00:00:00Z''::timestamptz, ready_at = now()) from u',
           pg_temp.fx('v33:1:tea'))),
  't|t', 'D-58 a set timestamp never changes: preparing → ready keeps the earlier preparing_at, sets ready_at (11 A5: served is reached through ready)');
select is(
  pg_temp.try33((select setup from pg_temp.t33_plant),
    format('with u as (update public.orders set state = ''cancelled'', preparing_at = now() where id = %L returning *) '
           'select format(''%%s|%%s'', preparing_at = ''2000-01-01T00:00:00Z''::timestamptz, cancelled_at = now()) from u',
           pg_temp.fx('v33:1:tea'))),
  't|t', 'D-58 a set timestamp never changes: preparing → cancelled keeps preparing_at even when the UPDATE supplies one');

-- (129)–(156) AC-13 / 11 AC-5 deferred visit/order consistency (28): one case per shape, forced with set constraints ----------
create temp table t33_shape (i int primary key, tea text[], shake text[], visit_status text, visit_reason text,
                             expect text not null, descr text not null);
insert into pg_temp.t33_shape values
  -- mismatches (15) → 23514 'visits: state mismatch'
  (1,  '{}',                            '{queued}',                  null, null, 'mismatch',
       'AC-2 backstop: active visit, raw shake locked → queued while tea is queued (not completed)'),
  (2,  '{preparing}',                   '{queued,preparing}',        null, null, 'mismatch',
       'active visit, tea preparing, shake preparing (shake out of locked, tea not completed)'),
  (3,  '{preparing,ready,served}',          '{queued}',                  null, null, 'mismatch',
       'active visit, tea served, shake queued (tea not completed)'),
  (4,  '{preparing,ready,served,completed}',  '{}',                        null, null, 'mismatch',
       'active visit, tea completed, shake still locked (unlock missing)'),
  (5,  '{preparing,ready,served,completed}',  '{queued,preparing,ready,served}', null, null, 'mismatch',
       'active visit, tea completed, shake served (a served shake must complete the visit)'),
  (6,  '{cancelled}',                   '{}',                        null, null, 'mismatch',
       'active visit with a cancelled tea'),
  (7,  '{}',                            '{cancelled}',               null, null, 'mismatch',
       'active visit with a cancelled shake'),
  (8,  '{}',                            '{}',                        'completed', 'served', 'mismatch',
       'completed visit, tea queued, shake locked (the 04 prelude shape; visits trigger alone)'),
  (9,  '{preparing,ready,served,completed}',  '{queued,preparing}',        'completed', 'served', 'mismatch',
       'completed visit, tea completed, shake preparing (shake not served)'),
  (10, '{preparing,ready,served}',          '{queued,preparing,ready,served}', 'completed', 'served', 'mismatch',
       'completed visit, tea served (not completed), shake served'),
  (11, '{}',                            '{cancelled}',               'cancelled', 'staff_cancelled', 'mismatch',
       'cancelled visit with an open tea (queued), shake cancelled'),
  (12, '{preparing}',                   '{cancelled}',               'cancelled', 'staff_cancelled', 'mismatch',
       'cancelled visit with an open tea (preparing), shake cancelled'),
  (13, '{cancelled}',                   '{}',                        'cancelled', 'staff_cancelled', 'mismatch',
       'cancelled visit, tea cancelled, shake still locked (shake not cancelled)'),
  (14, '{preparing,ready,served,completed}',  '{queued}',                  'cancelled', 'day_closed', 'mismatch',
       'cancelled (day_closed) visit, tea completed, shake queued (shake not cancelled)'),
  (15, '{preparing,ready,served}',          '{queued,preparing,ready,served}', 'cancelled', 'staff_cancelled', 'mismatch',
       'cancelled visit, tea served, shake served (shake not cancelled)'),
  -- consistent shapes (9) → ok
  (16, '{preparing}',                   '{}',                        null, null, 'ok',
       'active visit, tea preparing, shake locked'),
  (17, '{preparing,ready,served}',          '{}',                        null, null, 'ok',
       'active visit, tea served, shake locked'),
  (18, '{preparing,ready,served,completed}',  '{queued}',                  null, null, 'ok',
       'AC-2: active visit, tea completed and shake unlocked (queued) together'),
  (19, '{preparing,ready,served,completed}',  '{queued,preparing}',        null, null, 'ok',
       'active visit, tea completed, shake preparing'),
  (20, '{preparing,ready,served,completed}',  '{queued,preparing,ready,served}', 'completed', 'served', 'ok',
       'completed visit (served), tea completed, shake served'),
  (21, '{cancelled}',                   '{cancelled}',               'cancelled', 'staff_cancelled', 'ok',
       'cancelled visit (staff_cancelled), tea and shake cancelled'),
  (22, '{preparing,ready,served}',          '{cancelled}',               'cancelled', 'staff_cancelled', 'ok',
       'cancelled visit (staff_cancelled), served tea kept, shake cancelled (R-7)'),
  (23, '{preparing,ready,served,completed}',  '{queued,cancelled}',        'cancelled', 'day_closed', 'ok',
       'cancelled visit (day_closed), tea completed, shake cancelled from queued'),
  (24, '{preparing,ready,served,completed}',  '{queued,preparing,cancelled}', 'cancelled', 'staff_cancelled', 'ok',
       'cancelled visit (staff_cancelled), tea completed, shake cancelled from preparing'),
  -- 11 A5 (AC-5): `ready` shapes (4)
  (25, '{preparing,ready}',             '{}',                        null, null, 'ok',
       '11 AC-5: active visit, tea ready, shake locked'),
  (26, '{preparing,ready,served,completed}', '{queued,preparing,ready}', null, null, 'ok',
       '11 AC-5: active visit, tea completed, shake ready'),
  (27, '{preparing,ready}',             '{cancelled}',               'cancelled', 'staff_cancelled', 'mismatch',
       '11 AC-5: cancelled visit with an open tea (ready), shake cancelled'),
  (28, '{preparing,ready,served,completed}', '{queued,preparing,ready}', 'completed', 'served', 'mismatch',
       '11 AC-5: completed visit, tea completed, shake ready (shake not served)');
select is(
  pg_temp.try33(pg_temp.base33() || pg_temp.st33('v33:1:tea', s.tea) || pg_temp.st33('v33:1:shake', s.shake)
                || case when s.visit_status is null then '{}'::text[] else array[pg_temp.vu33(s.visit_status, s.visit_reason)] end,
                pg_temp.c33('force')),
  case s.expect when 'ok' then 'ok' else pg_temp.c33('mismatch') end,
  format('AC-13 deferred: %s → %s', s.descr, case s.expect when 'ok' then 'consistent at commit' else '23514 visits: state mismatch at commit' end))
  from pg_temp.t33_shape s
 order by s.i;

-- (129)–(131) AC-24 wait metrics (intent metric 9): one query over orders per kind, no audit join -----------------
-- Two visits at A; the order timestamps are written with orders_before_update disabled inside the case (the only
-- way to get distinct times in one transaction; the deferred state check is not forced). IST 2026-12-01:
--   V1 tea   queued 10:00, served 10:04 → 4 min · V1 shake queued 10:06, served 10:15 → 9 min
--   V2 tea   queued 10:01, served 10:03 → 2 min · V2 shake locked (not served: excluded)
create temp table t33_wait (k text primary key, q text not null);
insert into pg_temp.t33_wait values
  ('tea', format($q$select o.queued_at, o.served_at - o.queued_at as wait from public.orders o where o.center_id = %L and o.kind = 'tea' and o.served_at is not null and o.queued_at >= timestamptz '2026-12-01 00:00+05:30' and o.queued_at < timestamptz '2026-12-02 00:00+05:30' and o.visit_id in (%L, %L) order by o.queued_at$q$,
                 pg_temp.fx('A'), pg_temp.fx('v33:1'), pg_temp.fx('v33:2'))),
  ('shake', format($q$select o.queued_at, o.served_at - o.queued_at as wait from public.orders o where o.center_id = %L and o.kind = 'shake' and o.served_at is not null and o.queued_at >= timestamptz '2026-12-01 00:00+05:30' and o.queued_at < timestamptz '2026-12-02 00:00+05:30' and o.visit_id in (%L, %L) order by o.queued_at$q$,
                   pg_temp.fx('A'), pg_temp.fx('v33:1'), pg_temp.fx('v33:2')));
create temp table t33_wait_setup (setup text[] not null);
insert into pg_temp.t33_wait_setup
select pg_temp.base33('v33:1', 'M@A', 1) || pg_temp.base33('v33:2', 'SM@A', 2) || array[
  'alter table public.orders disable trigger orders_before_update',
  format('update public.orders set state = ''served'', queued_at = ''2026-12-01 10:00+05:30'', preparing_at = ''2026-12-01 10:01+05:30'', '
         'served_at = ''2026-12-01 10:04+05:30'' where id = %L', pg_temp.fx('v33:1:tea')),
  format('update public.orders set state = ''served'', queued_at = ''2026-12-01 10:06+05:30'', preparing_at = ''2026-12-01 10:08+05:30'', '
         'served_at = ''2026-12-01 10:15+05:30'' where id = %L', pg_temp.fx('v33:1:shake')),
  format('update public.orders set state = ''served'', queued_at = ''2026-12-01 10:01+05:30'', preparing_at = ''2026-12-01 10:02+05:30'', '
         'served_at = ''2026-12-01 10:03+05:30'' where id = %L', pg_temp.fx('v33:2:tea'))];
select is(
  pg_temp.try33((select setup from pg_temp.t33_wait_setup),
    format('select string_agg(w.wait::text, '','' order by w.queued_at) from (%s) w', (select q from pg_temp.t33_wait where k = 'tea'))),
  '00:04:00,00:02:00', 'AC-24 tea wait = served_at − queued_at per order (4 min, 2 min), from orders alone');
select is(
  pg_temp.try33((select setup from pg_temp.t33_wait_setup),
    format('select string_agg(w.wait::text, '','' order by w.queued_at) from (%s) w', (select q from pg_temp.t33_wait where k = 'shake'))),
  '00:09:00', 'AC-24 shake wait = served_at − queued_at of the shake (9 min; a locked shake is not counted)');

create function pg_temp.explain33(p_q text) returns text language plpgsql as $$
declare r record; acc text := '';
begin
  for r in execute 'explain ' || p_q loop
    acc := acc || r."QUERY PLAN" || E'\n';
  end loop;
  return acc;
end $$;
select ok(
  (select bool_and(pg_temp.explain33(q) ~ 'orders' and pg_temp.explain33(q) !~ 'audit_events') from pg_temp.t33_wait),
  'AC-24 both wait queries plan over orders and never touch audit_events (EXPLAIN)');

select * from finish();
rollback;
