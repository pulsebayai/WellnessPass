-- 05 step A5 (M1 part 2): the refund ledger rules, enforced by the DB (D-55; spec AC-12, AC-21 reason rule).
-- Spec: Data model → "M1 types, columns, constraints, indexes" (credit_ledger_one_refund_per_visit,
-- credit_ledger_shape with the refund form and the coalesce fail-closed wrap (A4 amendment, 07c2d29),
-- audit_reason_required + visit.cancelled / credit.refunded), "M1 trigger functions" (credit_ledger_reserved_types
-- refund branch, create or replace; new private.credit_ledger_refund_complete behind the deferred constraint trigger
-- credit_ledger_refund_complete). Plan Deviation D-9: audit_reason_required moved from A4 to A5, so this file starts
-- with its two red cases.
-- Everything runs as the migration owner (postgres) as raw INSERT/UPDATEs (H-4): no definer function, no RLS.
-- H-4: every visit, ledger, notes and audit row is created inside pg_temp.try34, a subtransaction that is always
-- rolled back at the end of its case, so no row, no pending deferred event (visits_complete, *_state_consistent,
-- credit_ledger_refund_complete), no disabled trigger, no deactivated center and no constraint mode outlives its case.
-- try34 never re-raises (tester A-5): a missing object (index, constraint trigger) is one not-ok line, never a file
-- abort.
-- The deferred checks are forced per case with SET CONSTRAINTS … IMMEDIATE followed by … DEFERRED (the second
-- restores the mode: a SET CONSTRAINTS that succeeds inside try34's inner block outlives the case's rollback; 0033).
-- Fixtures: test-utils/isolation_prelude_04.psql (03 personas; wallets M@A 15, SM@A 2, M2@A 3 paused, MAB@A 0;
-- centers A/B active, C inactive; staff S and center admin CA at A; +91 90000 030xx, in-transaction, rolled back;
-- H-1). seed04() is NOT called. Menu rows e2e-t34-* at A (top level). Tests never touch fixture wallets.
-- A refund-ready visit = one complete 04 visit at A (visit active, tea queued, shake locked, −1 debit, all in this
-- transaction) whose orders and visit are then moved through the allowed 05 edges to cancelled (A4 state machine).
-- Notes rows are written by staff S (actor_role 'staff') unless a case says otherwise; audit rows by S as 'staff'.
--
-- Red before A5 (expected, the stated reasons):
--   * D-9: a visit.cancelled / credit.refunded audit row with a null reason is accepted ('ok', expected 23514
--     audit_reason_required; the 03 form does not list them).
--   * catalog: no credit_ledger_one_refund_per_visit index, no credit_ledger_refund_complete constraint trigger,
--     credit_ledger_shape has no COALESCE wrap.
--   * every complete valid refund → 'setup failed: 22023 credit_ledger: entry type reserved' (04 refuses every
--     refund), expected 'ok' / balance; so also the second-refund (expected 23505), the deferred-check cases
--     (expected 23514 refund needs …) and the void-of-a-refund case, whose setup inserts a valid refund.
--   * credit_ledger_reserved_types disabled: refunds with quantity 2, a null visit_id, a subscription, a voided entry
--     or an order_ref are accepted by the 04 CHECK (refund: quantity > 0) → 'ok', expected 23514 credit_ledger_shape.
-- Green before A5 as well (guards): the 22023 refusals (04 refuses every refund), the reason-given audit rows, the
-- 03 rules that fire first, the notes actor_role CHECK, the BEFORE INSERT trigger order, the shape control.
begin;
create extension if not exists pgtap with schema extensions;
select plan(45);

\ir test-utils/isolation_prelude_04.psql

-- labels for this file's rows ---------------------------------------------------------------------------------------
insert into pg_temp.iso_fx (label, id) values
  ('mi34:tea',      '00000000-0000-4000-8000-0000000a3401'),
  ('mi34:hot',      '00000000-0000-4000-8000-0000000a3402'),
  ('mi34:shake',    '00000000-0000-4000-8000-0000000a3403'),
  ('v34:1',         '00000000-0000-4000-8000-0000000b3401'),
  ('v34:1:tea',     '00000000-0000-4000-8000-0000000b3411'),
  ('v34:1:shake',   '00000000-0000-4000-8000-0000000b3412'),
  ('v34:2',         '00000000-0000-4000-8000-0000000b3402'),
  ('v34:2:tea',     '00000000-0000-4000-8000-0000000b3421'),
  ('v34:2:shake',   '00000000-0000-4000-8000-0000000b3422'),
  ('v34:x',         '00000000-0000-4000-8000-0000000b34ff'),
  ('r34:1',         '00000000-0000-4000-8000-0000000c3401'),
  ('r34:2',         '00000000-0000-4000-8000-0000000c3402'),
  ('r34:3',         '00000000-0000-4000-8000-0000000c3403');

-- menu at A (top level, owner; queues no deferred event)
insert into public.menu_items (id, center_id, kind, code, label, sort_order) values
  (pg_temp.fx('mi34:tea'),   pg_temp.fx('A'), 'tea_flavor',      'e2e-t34-ginger',  'E2E T34 Ginger',  1),
  (pg_temp.fx('mi34:hot'),   pg_temp.fx('A'), 'tea_temperature', 'e2e-t34-hot',     'E2E T34 Hot',     1),
  (pg_temp.fx('mi34:shake'), pg_temp.fx('A'), 'shake',           'e2e-t34-vanilla', 'E2E T34 Vanilla', 1);

-- helpers ------------------------------------------------------------------------------------------------------
-- try34(setup[], probe): runs every setup statement, then the probe, all as the owner, in a subtransaction that is
-- always rolled back (H-4). Returns the probe's first column as text for a SELECT/WITH ('<null>' when null), 'ok'
-- for any other statement that succeeds, '<sqlstate> <message>' when the probe fails, 'setup failed: <sqlstate>
-- <message>' when a setup statement fails. Never re-raises: a missing object is a not-ok line, not an abort.
create function pg_temp.try34(p_setup text[], p_probe text) returns text language plpgsql as $$
declare v text; s text;
begin
  begin
    begin
      foreach s in array coalesce(p_setup, '{}'::text[]) loop
        execute s;
      end loop;
    exception when others then
      v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
      raise exception 'try34 rollback' using errcode = 'WP034';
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
    raise exception 'try34 rollback' using errcode = 'WP034';
  exception when sqlstate 'WP034' then
    null;
  end;
  return v;
end $$;

-- base34(visit, membership 'X@A', token, with_debit): one 04 visit at A (visit active, tea queued, shake locked and,
-- unless p_debit is false, the −1 debit of its own membership; all in this transaction, so the debit rule accepts it)
create function pg_temp.base34(p_v text default 'v34:1', p_m text default 'M@A', p_tok int default 1,
                               p_debit boolean default true) returns text[] language sql stable as $$
  select array[
    format('insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, request_id) '
           'values (%L, %L, %L, %L, ''2026-12-09'', %s, gen_random_uuid())',
           pg_temp.fx(p_v), pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'), p_tok),
    format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
           'temperature_id, temperature_code, temperature_label) values (%L, %L, %L, %L, ''tea'', ''queued'', %L, '
           '''e2e-t34-ginger'', ''E2E T34 Ginger'', %L, ''e2e-t34-hot'', ''E2E T34 Hot'')',
           pg_temp.fx(p_v || ':tea'), pg_temp.fx(p_v), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'),
           pg_temp.fx('mi34:tea'), pg_temp.fx('mi34:hot')),
    format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label) '
           'values (%L, %L, %L, %L, ''shake'', ''locked'', %L, ''e2e-t34-vanilla'', ''E2E T34 Vanilla'')',
           pg_temp.fx(p_v || ':shake'), pg_temp.fx(p_v), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'),
           pg_temp.fx('mi34:shake'))]
  || case when p_debit then array[
    format('insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id) '
           'values (%L, %L, %L, ''debit'', -1, %L)',
           pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'), pg_temp.fx(p_v))]
     else '{}'::text[] end
$$;

-- st34(order label, states[]): one UPDATE of the order's state per element, in order; a step into `preparing` is the
-- start and sets a synthetic owner (11 A5, E-3: orders: owner required; walks go through `ready`)
create function pg_temp.st34(p_o text, p_states text[]) returns text[] language sql stable as $$
  select array(select format('update public.orders set state = %L%s where id = %L', s,
                             case when s = 'preparing' then ', owner_id = gen_random_uuid()' else '' end, pg_temp.fx(p_o))
                 from unnest(p_states) with ordinality as x(s, i) order by i)
$$;

-- vu34(visit, status, end_reason): UPDATE of the visit's status and end_reason
create function pg_temp.vu34(p_v text, p_status text, p_reason text) returns text language sql stable as $$
  select format('update public.visits set status = %L, end_reason = %L where id = %L', p_status, p_reason, pg_temp.fx(p_v))
$$;

-- cancel34(visit, end_reason): tea queued→cancelled, shake locked→cancelled, visit active→cancelled (allowed edges)
create function pg_temp.cancel34(p_v text default 'v34:1', p_reason text default 'staff_cancelled')
returns text[] language sql stable as $$
  select pg_temp.st34(p_v || ':tea', '{cancelled}') || pg_temp.st34(p_v || ':shake', '{cancelled}')
         || pg_temp.vu34(p_v, 'cancelled', p_reason)
$$;

-- le34(id label|null, membership 'X@A', type, quantity, visit label|null, subscription label, voided entry label,
-- order_ref): one ledger row with an explicit id (null → default) and explicit visit_id
create function pg_temp.le34(p_id text, p_m text, p_type text, p_qty int, p_visit text, p_sub text default null,
                             p_voids text default null, p_ref text default null) returns text language sql stable as $$
  select format('insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity, '
                'subscription_id, voids_entry_id, order_ref, visit_id) values (%s, %L, %L, %L, %L, %s, %L, %L, %L, %L)',
                case when p_id is null then 'default' else quote_literal(pg_temp.fx(p_id)) end,
                pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx(split_part(p_m, '@', 2)),
                p_type, p_qty,
                case when p_sub is null then null else pg_temp.fx(p_sub) end,
                case when p_voids is null then null else pg_temp.fx(p_voids) end,
                p_ref,
                case when p_visit is null then null else pg_temp.fx(p_visit) end)
$$;

-- rf34(refund label, membership, visit): the +1 refund of a visit (the valid shape)
create function pg_temp.rf34(p_id text default 'r34:1', p_m text default 'M@A', p_visit text default 'v34:1')
returns text language sql stable as $$
  select pg_temp.le34(p_id, p_m, 'refund', 1, p_visit)
$$;

-- nt34(entry label, membership, reason|null, actor_role, actor persona): the credit_ledger_notes row of an entry
create function pg_temp.nt34(p_entry text default 'r34:1', p_m text default 'M@A',
                             p_reason text default 'E2E t34 member left', p_role text default 'staff',
                             p_actor text default 'S') returns text language sql stable as $$
  select format('insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role) '
                'values (%L, %L, %L, %L, %L, %L)',
                pg_temp.fx(p_entry), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx(split_part(p_m, '@', 2)),
                p_reason, pg_temp.fx(p_actor), p_role)
$$;

-- au34(action, object_type, object label, after jsonb text|null, reason|null): one audit row by S as staff at A
create function pg_temp.au34(p_action text, p_type text, p_object text, p_after text default null,
                             p_reason text default 'E2E t34 member left') returns text language sql stable as $$
  select format('insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, '
                'reason, after) values (%L, ''staff'', %L, %L, %L, %L, %L, %L::jsonb)',
                pg_temp.fx('S'), p_action, p_type, pg_temp.fx(p_object), pg_temp.fx('A'), p_reason, p_after)
$$;

-- the two valid audit forms of a refund (spec M1 credit_ledger_refund_complete)
create function pg_temp.au_refunded34(p_entry text default 'r34:1') returns text language sql stable as $$
  select pg_temp.au34('credit.refunded', 'ledger_entry', p_entry)
$$;
create function pg_temp.au_cancelled34(p_visit text default 'v34:1', p_entry text default 'r34:1')
returns text language sql stable as $$
  select pg_temp.au34('visit.cancelled', 'visit', p_visit,
                      json_build_object('status', 'cancelled', 'end_reason', 'staff_cancelled',
                                        'refund_entry_id', pg_temp.fx(p_entry))::text)
$$;

create temp table t34_c (k text primary key, v text not null);
insert into pg_temp.t34_c (k, v) values
  -- forced deferred checks ("at commit"); the trailing DEFERRED restores the mode (see header)
  ('force_rc',  'set constraints public.credit_ledger_refund_complete immediate; '
                'set constraints public.credit_ledger_refund_complete deferred'),
  ('force_all', 'set constraints public.credit_ledger_refund_complete, public.visits_complete, '
                'public.visits_state_consistent, public.orders_state_consistent immediate; '
                'set constraints public.credit_ledger_refund_complete, public.visits_complete, '
                'public.visits_state_consistent, public.orders_state_consistent deferred'),
  ('disable',   'alter table public.credit_ledger disable trigger credit_ledger_reserved_types'),
  ('reserved',  '22023 credit_ledger: entry type reserved'),
  ('shape',     '23514 new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"'),
  ('one',       '23505 duplicate key value violates unique constraint "credit_ledger_one_refund_per_visit"'),
  ('incomplete','23514 credit_ledger: refund needs a reason, an actor and an audit row'),
  ('audit',     '23514 new row for relation "audit_events" violates check constraint "audit_reason_required"'),
  ('negative',  '23514 credit_ledger: would_go_negative'),
  ('void',      '23514 credit_ledger: invalid void'),
  ('notes_role','23514 new row for relation "credit_ledger_notes" violates check constraint "credit_ledger_notes_actor_role_check"');
create function pg_temp.c34(p_k text) returns text language sql stable as $$
  select v from pg_temp.t34_c where k = p_k
$$;

-- probe: M@A balance / number of refunds naming v34:1
create function pg_temp.bal34(p_m text default 'M@A', p_v text default 'v34:1') returns text language sql stable as $$
  select format('select (select coalesce(sum(quantity), 0) from public.credit_ledger where membership_id = %L)::text '
                '|| ''/'' || (select count(*) from public.credit_ledger where visit_id = %L and entry_type = ''refund'')',
                pg_temp.fx('m:' || p_m), pg_temp.fx(p_v))
$$;

-- (1)–(5) D-9: audit_reason_required covers visit.cancelled and credit.refunded (first lines of the file) -------
select is(
  pg_temp.try34(null, pg_temp.au34('visit.cancelled', 'visit', 'v34:x', null, null)),
  pg_temp.c34('audit'),
  'D-9 / AC-21: owner insert of a visit.cancelled audit row with a null reason → 23514 audit_reason_required');
select is(
  pg_temp.try34(null, pg_temp.au34('credit.refunded', 'ledger_entry', 'r34:3', null, null)),
  pg_temp.c34('audit'),
  'D-9 / AC-21: owner insert of a credit.refunded audit row with a null reason → 23514 audit_reason_required');
select is(
  pg_temp.try34(null, pg_temp.au34('visit.cancelled', 'visit', 'v34:x')),
  'ok', 'guard: a visit.cancelled audit row with a reason is accepted');
select is(
  pg_temp.try34(null, pg_temp.au34('credit.refunded', 'ledger_entry', 'r34:3')),
  'ok', 'guard: a credit.refunded audit row with a reason is accepted');
select is(
  pg_temp.try34(null, pg_temp.au34('credit.voided', 'ledger_entry', 'r34:3', null, null)),
  pg_temp.c34('audit'),
  'guard: the 03 actions still need a reason (credit.voided with a null reason → 23514 audit_reason_required)');

-- (6)–(9) catalog -------------------------------------------------------------------------------------------------
select is(
  (select format('unique=%s cols=%s pred=%s', i.indisunique,
                 (select array_agg(a.attname::text) from unnest(i.indkey::int2[]) k(n)
                    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.n),
                 regexp_replace(pg_get_expr(i.indpred, i.indrelid), '::(public\.)?ledger_entry_type', '', 'g'))
     from pg_index i
    where i.indexrelid = to_regclass('public.credit_ledger_one_refund_per_visit')),
  'unique=t cols={visit_id} pred=(entry_type = ''refund'')',
  'credit_ledger_one_refund_per_visit: unique (visit_id) where entry_type = refund');
select is(
  (select format('%s|deferrable=%s|initially_deferred=%s|tgtype=%s|constraint=%s|enabled=%s|when=%s',
                 t.tgfoid::regproc, t.tgdeferrable, t.tginitdeferred, t.tgtype, t.tgconstraint <> 0, t.tgenabled,
                 regexp_replace(substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) EXECUTE'),
                                '::(public\.)?ledger_entry_type', '', 'g'))
     from pg_trigger t
    where t.tgrelid = 'public.credit_ledger'::regclass and t.tgname = 'credit_ledger_refund_complete'),
  'private.credit_ledger_refund_complete|deferrable=t|initially_deferred=t|tgtype=5|constraint=t|enabled=O|when=(new.entry_type = ''refund'')',
  'credit_ledger_refund_complete: constraint trigger AFTER INSERT FOR EACH ROW WHEN (new.entry_type = refund), DEFERRABLE INITIALLY DEFERRED, runs private.credit_ledger_refund_complete()');
select ok(
  coalesce((select pg_get_constraintdef(c.oid) ~* '^CHECK \(COALESCE\('
              from pg_constraint c
             where c.conrelid = 'public.credit_ledger'::regclass and c.conname = 'credit_ledger_shape'), false),
  'credit_ledger_shape is fail closed: the CASE is wrapped in COALESCE(…, false) (A4 amendment)');
select is(
  array(select t.tgname::text from pg_trigger t
         where t.tgrelid = 'public.credit_ledger'::regclass and not t.tgisinternal
           and t.tgtype & 4 = 4 and t.tgtype & 2 = 2
         order by t.tgname::text collate "C"),
  array['credit_ledger_before_insert', 'credit_ledger_reserved_types'],
  'guard: the BEFORE INSERT triggers on credit_ledger are still exactly before_insert then reserved_types (N1)');

-- (10)–(16) the complete valid refund (controls: every refusal below is not vacuous) -------------------------------
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[pg_temp.rf34(), pg_temp.nt34(), pg_temp.au_refunded34()],
                pg_temp.c34('force_all')),
  'ok', 'AC-12: cancelled visit + refund +1 + notes (staff, reason) + credit.refunded audit naming it → passes every check at commit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[pg_temp.rf34(), pg_temp.nt34(), pg_temp.au_refunded34(), pg_temp.c34('force_all')],
                pg_temp.bal34()),
  '15/1', 'AC-12: after that refund M@A balance = SUM = 15 − 1 (debit) + 1 (refund) = 15, and exactly one refund names the visit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[pg_temp.rf34(), pg_temp.nt34(), pg_temp.au_cancelled34()],
                pg_temp.c34('force_all')),
  'ok', 'AC-12: the cancel+refund form (visit.cancelled audit with after.refund_entry_id = the refund) → passes at commit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[pg_temp.rf34(), pg_temp.nt34('r34:1', 'M@A', 'E2E t34 member left', 'center_admin', 'CA'),
                         pg_temp.au_refunded34()],
                pg_temp.c34('force_all')),
  'ok', 'AC-12: notes actor_role center_admin is accepted at commit');
select is(
  pg_temp.try34(array[format('update public.center_memberships set status = ''active'' where id = %L', pg_temp.fx('m:M2@A'))]
                || pg_temp.base34('v34:1', 'M2@A')
                || array[format('update public.center_memberships set status = ''paused'' where id = %L', pg_temp.fx('m:M2@A'))]
                || pg_temp.cancel34()
                || array[pg_temp.rf34('r34:1', 'M2@A'), pg_temp.nt34('r34:1', 'M2@A'), pg_temp.au_refunded34(),
                         pg_temp.c34('force_all')],
                pg_temp.bal34('M2@A')),
  '3/1', 'AC-12 / O-2: a paused membership is refunded (M2@A: 3 − 1 + 1 = 3, one refund)');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34('v34:1', 'day_closed')
                || array[pg_temp.rf34(), pg_temp.nt34(), pg_temp.au_refunded34()],
                pg_temp.c34('force_all')),
  'ok', 'AC-12: a day_closed visit (cancelled, shake cancelled) is refundable');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.st34('v34:1:tea', '{preparing,ready,served}')
                || pg_temp.st34('v34:1:shake', '{cancelled}') || pg_temp.vu34('v34:1', 'cancelled', 'staff_cancelled')
                || array[pg_temp.rf34(), pg_temp.nt34(), pg_temp.au_refunded34()],
                pg_temp.c34('force_all')),
  'ok', 'AC-12: a cancelled visit whose tea was served (kept) and whose shake is cancelled is refundable');

-- (17)–(25) AC-12 refusals → 22023 'credit_ledger: entry type reserved' (trigger refund branch) ------------------
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34(), pg_temp.le34('r34:1', 'M@A', 'refund', 1, null)),
  pg_temp.c34('reserved'), 'AC-12: refund +1 with a null visit_id → 22023');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34(), pg_temp.le34('r34:1', 'M@A', 'refund', 2, 'v34:1')),
  pg_temp.c34('reserved'), 'AC-12: refund +2 for a cancelled visit (quantity ≠ 1) → 22023');
select is(
  pg_temp.try34(pg_temp.base34(), pg_temp.rf34()),
  pg_temp.c34('reserved'), 'AC-12: refund +1 for an active visit (not cancelled) → 22023');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.st34('v34:1:tea', '{preparing,ready,served,completed}')
                || pg_temp.st34('v34:1:shake', '{queued,preparing,ready,served}') || pg_temp.vu34('v34:1', 'completed', 'served'),
                pg_temp.rf34()),
  pg_temp.c34('reserved'), 'AC-12: refund +1 for a completed visit (shake served; 07 override) → 22023');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34(), pg_temp.rf34('r34:1', 'SM@A', 'v34:1')),
  pg_temp.c34('reserved'), 'AC-12: refund +1 on SM@A naming M@A''s cancelled visit (other membership) → 22023');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.st34('v34:1:tea', '{cancelled}')
                || pg_temp.vu34('v34:1', 'cancelled', 'staff_cancelled'),
                pg_temp.rf34()),
  pg_temp.c34('reserved'), 'AC-12: refund +1 for a cancelled visit whose shake is not cancelled (locked) → 22023');
select is(
  pg_temp.try34(pg_temp.base34('v34:1', 'M@A', 1, false) || pg_temp.cancel34(), pg_temp.rf34()),
  pg_temp.c34('reserved'), 'AC-12: refund +1 for a cancelled visit with no −1 debit of its own → 22023');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[format('update public.centers set is_active = false where id = %L', pg_temp.fx('A'))],
                pg_temp.rf34()),
  pg_temp.c34('reserved'), 'AC-12: refund +1 for a cancelled visit at a center deactivated since → 22023');
select is(
  pg_temp.try34(null, pg_temp.rf34('r34:1', 'M@A', 'v34:x')),
  pg_temp.c34('reserved'), 'AC-12: refund +1 naming an unknown visit → 22023 (before the FK)');

-- (26) AC-12 one refund per visit ----------------------------------------------------------------------------------
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.rf34()], pg_temp.rf34('r34:2')),
  pg_temp.c34('one'), 'AC-12: a second refund +1 for the same cancelled visit → 23505 credit_ledger_one_refund_per_visit');

-- (27)–(32) AC-12 shape with credit_ledger_reserved_types disabled (in the case) → 23514 credit_ledger_shape ------
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.c34('disable')],
                pg_temp.le34('r34:1', 'M@A', 'refund', 2, 'v34:1')),
  pg_temp.c34('shape'), 'AC-12 (trigger disabled): refund +2 for a cancelled visit → 23514 credit_ledger_shape');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.c34('disable')],
                pg_temp.le34('r34:1', 'M@A', 'refund', 1, null)),
  pg_temp.c34('shape'), 'AC-12 (trigger disabled): refund +1 with a null visit_id → 23514 credit_ledger_shape');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.c34('disable')],
                pg_temp.le34('r34:1', 'M@A', 'refund', 1, 'v34:1', 's:M@A')),
  pg_temp.c34('shape'), 'AC-12 (trigger disabled): refund +1 with a subscription_id → 23514 credit_ledger_shape');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.c34('disable')],
                pg_temp.le34('r34:1', 'M@A', 'refund', 1, 'v34:1', null, 'e:M@A:ob')),
  pg_temp.c34('shape'), 'AC-12 (trigger disabled): refund +1 with a voids_entry_id → 23514 credit_ledger_shape');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.c34('disable')],
                pg_temp.le34('r34:1', 'M@A', 'refund', 1, 'v34:1', null, null, 'E2E-T34-0001')),
  pg_temp.c34('shape'), 'AC-12 (trigger disabled): refund +1 with an order_ref → 23514 credit_ledger_shape');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.c34('disable')], pg_temp.rf34()),
  'ok', 'control (trigger disabled): refund +1 for the cancelled visit with nothing else set passes the CHECK');

-- (33)–(40) AC-12 deferred credit_ledger_refund_complete → 23514 at commit ----------------------------------------
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.rf34(), pg_temp.au_refunded34()],
                pg_temp.c34('force_rc')),
  pg_temp.c34('incomplete'), 'AC-12: refund with its credit.refunded audit row but no notes row → 23514 at commit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.rf34(), pg_temp.nt34()],
                pg_temp.c34('force_rc')),
  pg_temp.c34('incomplete'), 'AC-12: refund with its notes row but no audit row → 23514 at commit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.rf34()], pg_temp.c34('force_rc')),
  pg_temp.c34('incomplete'), 'AC-12: refund with neither notes nor audit row → 23514 at commit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[pg_temp.rf34(), pg_temp.nt34('r34:1', 'M@A', null), pg_temp.au_refunded34()],
                pg_temp.c34('force_rc')),
  pg_temp.c34('incomplete'), 'AC-12: refund whose notes row has a null reason → 23514 at commit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[pg_temp.rf34(), pg_temp.nt34('r34:1', 'M@A', 'E2E t34 member left', 'system'),
                         pg_temp.au_refunded34()],
                pg_temp.c34('force_rc')),
  pg_temp.c34('incomplete'), 'AC-12: refund whose notes actor_role is system (not staff|center_admin) → 23514 at commit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[pg_temp.rf34(), pg_temp.nt34('r34:1', 'M@A', 'E2E t34 member left', 'platform_admin', 'PA'),
                         pg_temp.au_refunded34()],
                pg_temp.c34('force_rc')),
  pg_temp.c34('incomplete'), 'AC-12: refund whose notes actor_role is platform_admin (no center role, R-4) → 23514 at commit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[pg_temp.rf34(), pg_temp.nt34(), pg_temp.au34('credit.refunded', 'ledger_entry', 'v34:1')],
                pg_temp.c34('force_rc')),
  pg_temp.c34('incomplete'), 'AC-12: refund whose credit.refunded audit row names another object → 23514 at commit');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34()
                || array[pg_temp.rf34(), pg_temp.nt34(),
                         pg_temp.au34('visit.cancelled', 'visit', 'v34:1',
                                      '{"status":"cancelled","end_reason":"staff_cancelled","refund_entry_id":null}')],
                pg_temp.c34('force_rc')),
  pg_temp.c34('incomplete'), 'AC-12: refund whose visit.cancelled audit row has no after.refund_entry_id → 23514 at commit');

-- (41) guard: actor_role 'self' cannot be written to credit_ledger_notes at all (03 CHECK), so the plan's
-- "notes with actor_role 'self'" case is covered by the system / platform_admin cases above (tester deviation)
select is(
  pg_temp.try34(null, pg_temp.nt34('r34:3', 'M@A', 'E2E t34 self', 'self', 'M')),
  pg_temp.c34('notes_role'),
  'guard: a credit_ledger_notes row with actor_role self → 23514 credit_ledger_notes_actor_role_check (03)');

-- (42)–(44) the 03 rules still fire first, unchanged ------------------------------------------------------------
select is(
  pg_temp.try34(null, pg_temp.le34('r34:1', 'MAB@A', 'refund', -1, null)),
  pg_temp.c34('negative'),
  'AC-12: refund −1 on an empty wallet (MAB@A, 0) → 23514 would_go_negative (balance rule first, N1)');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.rf34()],
                pg_temp.le34(null, 'M@A', 'grant_void', -1, null, 's:M@A', 'r34:1')),
  pg_temp.c34('void'), 'AC-12: a grant_void naming a refund (wrong type) → 23514 invalid void (03 void rule)');
select is(
  pg_temp.try34(pg_temp.base34() || pg_temp.cancel34() || array[pg_temp.rf34()],
                pg_temp.le34(null, 'M@A', 'opening_balance_void', -1, null, null, 'r34:1')),
  pg_temp.c34('void'), 'AC-12: an opening_balance_void naming a refund (wrong type) → 23514 invalid void (03 void rule)');

-- (45) 04 debit rule unchanged: a debit for a cancelled visit is still refused --------------------------------------
select is(
  pg_temp.try34(pg_temp.base34('v34:1', 'M@A', 1, false) || pg_temp.cancel34(),
                pg_temp.le34(null, 'M@A', 'debit', -1, 'v34:1')),
  pg_temp.c34('reserved'), 'guard: a −1 debit for a cancelled visit → 22023 (04 debit rule unchanged)');

select * from finish();
rollback;
