-- 07 step A2 (M1 + M2 parts 1–5): the adjustment ledger rules, enforced by the DB (D-63; spec AC-7, M1, M2 parts
-- 1–5). Spec: Data model → "M1" (alter type … add value if not exists 'adjustment'), "M2" Shape (credit_ledger_shape
-- + adjustment branch, COALESCE fail closed), Index (credit_ledger_one_credit_back_per_visit), Audit reason
-- (audit_reason_required + credit.adjusted), credit_ledger_reserved_types (07 adjustment block appended), Deferred
-- adjustment check (private.credit_ledger_adjustment_complete behind the constraint trigger of the same name).
-- Harness: the 0034 pattern (H-4). Everything runs as the migration owner (postgres) as raw INSERT/UPDATEs: no
-- definer function, no RLS. Every visit, ledger, notes and audit row is created inside pg_temp.try43, a
-- subtransaction that is always rolled back at the end of its case, so no row, no pending deferred event, no
-- disabled trigger, no deactivated center and no constraint mode outlives its case. try43 never re-raises: a missing
-- object or enum value is one not-ok line, never a file abort.
-- Deferred checks are forced per case with SET CONSTRAINTS … IMMEDIATE followed by … DEFERRED (restores the mode).
-- Fixtures: test-utils/isolation_prelude_04.psql (03 personas; wallets M@A 15, SM@A 2, M2@A 3 paused, MAB@A 0;
-- centers A/B active, C inactive; staff S, center admin CA at A, platform admin PA; +91 90000 030xx, in-transaction,
-- rolled back; H-1). seed04() is NOT called. Menu rows e2e-t43-* at A (top level). Fixture wallets never touched.
-- Adjustment notes and audit rows are written by center admin CA ('center_admin') unless a case says otherwise.
-- Reasons carry 'E2E t43'.
--
-- Plan A2 tester annotation: the "M1 applied a second time is a no-op" line is NOT a pgTAP case (re-running ADD VALUE
-- inside this transaction would add the value on the red stack and the next use fails "unsafe use of new value",
-- a wrong-reason red). Here: enum_has_labels (adjustment after the 05 labels, in order); the re-run proof is
-- supabase/tests/migrations/02_app_role.test.sh (downs, then `supabase migration up` re-applies M1), read in
-- junit-db-migrations.xml of the green run.
-- notes actor_role 'self' cannot be written to credit_ledger_notes at all (03 CHECK), so the deferred "actor_role
-- self" case is the 03 CHECK guard below; staff and system are the deferred cases (0034 precedent).
--
-- Red before A2 (expected): every case that inserts an adjustment → '22P02 invalid input value for enum
-- ledger_entry_type: "adjustment"' (as the probe, or 'setup failed: 22P02 …' when in the setup); enum_has_labels,
-- the credit_back index, the adjustment_complete trigger, the shape adjustment branch and the audit_reason_required
-- list are not ok; the credit.adjusted null-reason audit row is accepted ('ok', expected 23514).
-- Green before A2 as well (guards): credit_ledger_one_refund_per_visit still present, the BEFORE INSERT trigger
-- list, a credit.adjusted audit row with a reason, the notes actor_role self CHECK.
begin;
create extension if not exists pgtap with schema extensions;
select plan(46);

\ir test-utils/isolation_prelude_04.psql

-- labels for this file's rows ---------------------------------------------------------------------------------------
insert into pg_temp.iso_fx (label, id) values
  ('mi43:tea',      '00000000-0000-4000-8000-0000000a4301'),
  ('mi43:hot',      '00000000-0000-4000-8000-0000000a4302'),
  ('mi43:shake',    '00000000-0000-4000-8000-0000000a4303'),
  ('v43:1',         '00000000-0000-4000-8000-0000000b4301'),
  ('v43:1:tea',     '00000000-0000-4000-8000-0000000b4311'),
  ('v43:1:shake',   '00000000-0000-4000-8000-0000000b4312'),
  ('v43:x',         '00000000-0000-4000-8000-0000000b43ff'),
  ('a43:1',         '00000000-0000-4000-8000-0000000c4301'),
  ('a43:2',         '00000000-0000-4000-8000-0000000c4302'),
  ('r43:1',         '00000000-0000-4000-8000-0000000c4311');

-- menu at A (top level, owner; queues no deferred event)
insert into public.menu_items (id, center_id, kind, code, label, sort_order) values
  (pg_temp.fx('mi43:tea'),   pg_temp.fx('A'), 'tea_flavor',      'e2e-t43-ginger',  'E2E T43 Ginger',  1),
  (pg_temp.fx('mi43:hot'),   pg_temp.fx('A'), 'tea_temperature', 'e2e-t43-hot',     'E2E T43 Hot',     1),
  (pg_temp.fx('mi43:shake'), pg_temp.fx('A'), 'shake',           'e2e-t43-vanilla', 'E2E T43 Vanilla', 1);

-- helpers ------------------------------------------------------------------------------------------------------
-- try43(setup[], probe): as 0034 try34. Returns the probe's first column as text for a SELECT/WITH ('<null>' when
-- null), 'ok' for any other statement that succeeds, '<sqlstate> <message>' when the probe fails, 'setup failed:
-- <sqlstate> <message>' when a setup statement fails. Always rolled back; never re-raises.
create function pg_temp.try43(p_setup text[], p_probe text) returns text language plpgsql as $$
declare v text; s text;
begin
  begin
    begin
      foreach s in array coalesce(p_setup, '{}'::text[]) loop
        execute s;
      end loop;
    exception when others then
      v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
      raise exception 'try43 rollback' using errcode = 'WP043';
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
    raise exception 'try43 rollback' using errcode = 'WP043';
  exception when sqlstate 'WP043' then
    null;
  end;
  return v;
end $$;

-- base43(visit, membership 'X@A', token, with_debit): one 04 visit at A (visit active, tea queued, shake locked and,
-- unless p_debit is false, the −1 debit of its own membership; all in this transaction)
create function pg_temp.base43(p_v text default 'v43:1', p_m text default 'M@A', p_tok int default 1,
                               p_debit boolean default true) returns text[] language sql stable as $$
  select array[
    format('insert into public.visits (id, membership_id, user_id, center_id, service_day, token_no, request_id) '
           'values (%L, %L, %L, %L, ''2026-12-09'', %s, gen_random_uuid())',
           pg_temp.fx(p_v), pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'), p_tok),
    format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label, '
           'temperature_id, temperature_code, temperature_label) values (%L, %L, %L, %L, ''tea'', ''queued'', %L, '
           '''e2e-t43-ginger'', ''E2E T43 Ginger'', %L, ''e2e-t43-hot'', ''E2E T43 Hot'')',
           pg_temp.fx(p_v || ':tea'), pg_temp.fx(p_v), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'),
           pg_temp.fx('mi43:tea'), pg_temp.fx('mi43:hot')),
    format('insert into public.orders (id, visit_id, user_id, center_id, kind, state, item_id, item_code, item_label) '
           'values (%L, %L, %L, %L, ''shake'', ''locked'', %L, ''e2e-t43-vanilla'', ''E2E T43 Vanilla'')',
           pg_temp.fx(p_v || ':shake'), pg_temp.fx(p_v), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'),
           pg_temp.fx('mi43:shake'))]
  || case when p_debit then array[
    format('insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity, visit_id) '
           'values (%L, %L, %L, ''debit'', -1, %L)',
           pg_temp.fx('m:' || p_m), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx('A'), pg_temp.fx(p_v))]
     else '{}'::text[] end
$$;

-- st43(order label, states[]): one UPDATE of the order's state per element, in order; a step into `preparing` is the
-- start and sets a synthetic owner (11 A5, E-3: orders: owner required; walks go through `ready`)
create function pg_temp.st43(p_o text, p_states text[]) returns text[] language sql stable as $$
  select array(select format('update public.orders set state = %L%s where id = %L', s,
                             case when s = 'preparing' then ', owner_id = gen_random_uuid()' else '' end, pg_temp.fx(p_o))
                 from unnest(p_states) with ordinality as x(s, i) order by i)
$$;

-- vu43(visit, status, end_reason): UPDATE of the visit's status and end_reason
create function pg_temp.vu43(p_v text, p_status text, p_reason text) returns text language sql stable as $$
  select format('update public.visits set status = %L, end_reason = %L where id = %L', p_status, p_reason, pg_temp.fx(p_v))
$$;

-- cancel43(visit): tea queued→cancelled, shake locked→cancelled, visit active→cancelled (staff_cancelled)
create function pg_temp.cancel43(p_v text default 'v43:1') returns text[] language sql stable as $$
  select pg_temp.st43(p_v || ':tea', '{cancelled}') || pg_temp.st43(p_v || ':shake', '{cancelled}')
         || pg_temp.vu43(p_v, 'cancelled', 'staff_cancelled')
$$;

-- complete43(visit): tea → completed, shake → served, visit → completed (served) through the allowed 05 edges
create function pg_temp.complete43(p_v text default 'v43:1') returns text[] language sql stable as $$
  select pg_temp.st43(p_v || ':tea', '{preparing,ready,served,completed}')
         || pg_temp.st43(p_v || ':shake', '{queued,preparing,ready,served}') || pg_temp.vu43(p_v, 'completed', 'served')
$$;

-- le43(id label|null, membership 'X@A', type, quantity, visit label|null, subscription label, voided entry label,
-- order_ref): one ledger row with an explicit id (null → default) and explicit visit_id
create function pg_temp.le43(p_id text, p_m text, p_type text, p_qty int, p_visit text, p_sub text default null,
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

-- adj43(id label, membership, quantity, visit label|null): an adjustment row
create function pg_temp.adj43(p_id text default 'a43:1', p_m text default 'M@A', p_qty int default 5,
                              p_visit text default null) returns text language sql stable as $$
  select pg_temp.le43(p_id, p_m, 'adjustment', p_qty, p_visit)
$$;

-- nt43(entry label, membership, reason|null, actor_role, actor persona): the credit_ledger_notes row of an entry
create function pg_temp.nt43(p_entry text default 'a43:1', p_m text default 'M@A',
                             p_reason text default 'E2E t43 correction', p_role text default 'center_admin',
                             p_actor text default 'CA') returns text language sql stable as $$
  select format('insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role) '
                'values (%L, %L, %L, %L, %L, %L)',
                pg_temp.fx(p_entry), pg_temp.fx(split_part(p_m, '@', 1)), pg_temp.fx(split_part(p_m, '@', 2)),
                p_reason, pg_temp.fx(p_actor), p_role)
$$;

-- au43(action, object_type, object label, reason|null, actor persona, actor_role): one audit row at A
create function pg_temp.au43(p_action text default 'credit.adjusted', p_type text default 'ledger_entry',
                             p_object text default 'a43:1', p_reason text default 'E2E t43 correction',
                             p_actor text default 'CA', p_role text default 'center_admin')
returns text language sql stable as $$
  select format('insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, '
                'reason) values (%L, %L, %L, %L, %L, %L, %L)',
                pg_temp.fx(p_actor), p_role, p_action, p_type, pg_temp.fx(p_object), pg_temp.fx('A'), p_reason)
$$;

-- full43(entry, membership, actor, role): notes + credit.adjusted audit row of an adjustment (the valid set)
create function pg_temp.full43(p_entry text default 'a43:1', p_m text default 'M@A', p_actor text default 'CA',
                               p_role text default 'center_admin') returns text[] language sql stable as $$
  select array[pg_temp.nt43(p_entry, p_m, 'E2E t43 correction', p_role, p_actor),
               pg_temp.au43('credit.adjusted', 'ledger_entry', p_entry, 'E2E t43 correction', p_actor, p_role)]
$$;

create temp table t43_c (k text primary key, v text not null);
insert into pg_temp.t43_c (k, v) values
  -- forced deferred checks ("at commit"); the trailing DEFERRED restores the mode
  ('force_adj', 'set constraints public.credit_ledger_adjustment_complete immediate; '
                'set constraints public.credit_ledger_adjustment_complete deferred'),
  ('force_all', 'set constraints public.credit_ledger_adjustment_complete, public.visits_complete, '
                'public.visits_state_consistent, public.orders_state_consistent immediate; '
                'set constraints public.credit_ledger_adjustment_complete, public.visits_complete, '
                'public.visits_state_consistent, public.orders_state_consistent deferred'),
  ('disable',   'alter table public.credit_ledger disable trigger credit_ledger_reserved_types'),
  ('disable_bi','alter table public.credit_ledger disable trigger credit_ledger_before_insert'),
  ('deact',     'update public.centers set is_active = false where id = ''00000000-0000-4000-8000-0000000c3001'''),
  ('reserved',  '22023 credit_ledger: entry type reserved'),
  ('shape',     '23514 new row for relation "credit_ledger" violates check constraint "credit_ledger_shape"'),
  ('one_back',  '23505 duplicate key value violates unique constraint "credit_ledger_one_credit_back_per_visit"'),
  ('incomplete','23514 credit_ledger: adjustment needs a reason, an admin actor and an audit row'),
  ('audit',     '23514 new row for relation "audit_events" violates check constraint "audit_reason_required"'),
  ('negative',  '23514 credit_ledger: would_go_negative'),
  ('notes_role','23514 new row for relation "credit_ledger_notes" violates check constraint "credit_ledger_notes_actor_role_check"');
create function pg_temp.c43(p_k text) returns text language sql stable as $$
  select v from pg_temp.t43_c where k = p_k
$$;

-- probe: membership balance / number of refunds + adjustments naming the visit
create function pg_temp.bal43(p_m text default 'M@A', p_v text default 'v43:1') returns text language sql stable as $$
  select format('select (select coalesce(sum(quantity), 0) from public.credit_ledger where membership_id = %L)::text '
                '|| ''/'' || (select count(*) from public.credit_ledger where visit_id = %L '
                'and entry_type::text in (''refund'', ''adjustment''))',
                pg_temp.fx('m:' || p_m), pg_temp.fx(p_v))
$$;

-- (1)–(7) catalog ---------------------------------------------------------------------------------------------------
select enum_has_labels('public', 'ledger_entry_type',
  array['grant', 'grant_void', 'opening_balance', 'opening_balance_void', 'debit', 'refund', 'adjustment'],
  'M1: ledger_entry_type labels = the 05 labels in order, then adjustment (re-run no-op proven by supabase/tests/migrations/07_down.test.sh, A6)');
select is(
  (select format('unique=%s cols=%s pred=%s', i.indisunique,
                 (select array_agg(a.attname::text) from unnest(i.indkey::int2[]) k(n)
                    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.n),
                 regexp_replace(pg_get_expr(i.indpred, i.indrelid), '::(public\.)?ledger_entry_type', '', 'g'))
     from pg_index i
    where i.indexrelid = to_regclass('public.credit_ledger_one_credit_back_per_visit')),
  'unique=t cols={visit_id} pred=(entry_type = ANY (ARRAY[''refund'', ''adjustment'']))',
  'AC-7: credit_ledger_one_credit_back_per_visit = unique (visit_id) where entry_type in (refund, adjustment)');
select is(
  (select format('unique=%s cols=%s pred=%s', i.indisunique,
                 (select array_agg(a.attname::text) from unnest(i.indkey::int2[]) k(n)
                    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.n),
                 regexp_replace(pg_get_expr(i.indpred, i.indrelid), '::(public\.)?ledger_entry_type', '', 'g'))
     from pg_index i
    where i.indexrelid = to_regclass('public.credit_ledger_one_refund_per_visit')),
  'unique=t cols={visit_id} pred=(entry_type = ''refund'')',
  'guard: credit_ledger_one_refund_per_visit (05) still present, unchanged');
select is(
  (select format('%s|deferrable=%s|initially_deferred=%s|tgtype=%s|constraint=%s|enabled=%s|when=%s',
                 t.tgfoid::regproc, t.tgdeferrable, t.tginitdeferred, t.tgtype, t.tgconstraint <> 0, t.tgenabled,
                 regexp_replace(substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) EXECUTE'),
                                '::(public\.)?ledger_entry_type', '', 'g'))
     from pg_trigger t
    where t.tgrelid = 'public.credit_ledger'::regclass and t.tgname = 'credit_ledger_adjustment_complete'),
  'private.credit_ledger_adjustment_complete|deferrable=t|initially_deferred=t|tgtype=5|constraint=t|enabled=O|when=(new.entry_type = ''adjustment'')',
  'AC-7: credit_ledger_adjustment_complete: constraint trigger AFTER INSERT FOR EACH ROW WHEN (new.entry_type = adjustment), DEFERRABLE INITIALLY DEFERRED, runs private.credit_ledger_adjustment_complete()');
select ok(
  coalesce((select pg_get_constraintdef(c.oid) ~* '^CHECK \(COALESCE\('
                   and pg_get_constraintdef(c.oid) ~ 'WHEN ''adjustment''::(public\.)?ledger_entry_type THEN'
              from pg_constraint c
             where c.conrelid = 'public.credit_ledger'::regclass and c.conname = 'credit_ledger_shape'), false),
  'AC-7: credit_ledger_shape is still COALESCE(…, false) and has an adjustment branch');
select ok(
  coalesce((select position('''credit.adjusted''' in pg_get_constraintdef(c.oid)) > 0
                   and position('''credit.refunded''' in pg_get_constraintdef(c.oid)) > 0
                   and position('''visit.cancelled''' in pg_get_constraintdef(c.oid)) > 0
              from pg_constraint c
             where c.conrelid = 'public.audit_events'::regclass and c.conname = 'audit_reason_required'), false),
  'M2 part 3: audit_reason_required lists credit.adjusted (and keeps the 05 credit.refunded, visit.cancelled)');
select is(
  array(select t.tgname::text from pg_trigger t
         where t.tgrelid = 'public.credit_ledger'::regclass and not t.tgisinternal
           and t.tgtype & 4 = 4 and t.tgtype & 2 = 2
         order by t.tgname::text collate "C"),
  array['credit_ledger_before_insert', 'credit_ledger_reserved_types'],
  'guard: the BEFORE INSERT triggers on credit_ledger are still exactly before_insert then reserved_types (N1)');

-- (8)–(9) audit reason --------------------------------------------------------------------------------------------
select is(
  pg_temp.try43(null, pg_temp.au43('credit.adjusted', 'ledger_entry', 'a43:2', null)),
  pg_temp.c43('audit'),
  'AC-7 / M2 part 3: owner insert of a credit.adjusted audit row with a null reason → 23514 audit_reason_required');
select is(
  pg_temp.try43(null, pg_temp.au43('credit.adjusted', 'ledger_entry', 'a43:2')),
  'ok', 'guard: a credit.adjusted audit row with a reason is accepted');

-- (10)–(16) the complete set passes (controls: every refusal below is not vacuous) ----------------------------------
select is(
  pg_temp.try43(array[pg_temp.adj43()] || pg_temp.full43(), pg_temp.c43('force_adj')),
  'ok', 'AC-7: adjustment +5 + notes (center_admin CA, reason) + credit.adjusted audit naming it → passes at commit');
select is(
  pg_temp.try43(array[pg_temp.adj43()] || pg_temp.full43() || pg_temp.c43('force_adj'), pg_temp.bal43()),
  '20/0', 'AC-7: after that adjustment M@A balance = SUM = 15 + 5 = 20, no visit-linked credit-back');
select is(
  pg_temp.try43(array[pg_temp.adj43('a43:1', 'M@A', -3)] || pg_temp.full43('a43:1', 'M@A', 'PA', 'platform_admin')
                || pg_temp.c43('force_adj'), pg_temp.bal43()),
  '12/0', 'AC-7: adjustment −3 with notes/audit by platform admin PA passes at commit (M@A 15 − 3 = 12)');
select is(
  pg_temp.try43(array[pg_temp.adj43('a43:1', 'M2@A', 2)] || pg_temp.full43('a43:1', 'M2@A')
                || pg_temp.c43('force_adj'), pg_temp.bal43('M2@A')),
  '5/0', 'AC-7 / O-1: a paused membership may be adjusted (M2@A paused: 3 + 2 = 5)');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.cancel43() || array[pg_temp.adj43('a43:1', 'M@A', 1, 'v43:1')]
                || pg_temp.full43(), pg_temp.c43('force_all')),
  'ok', 'AC-7: visit-linked +1 for a cancelled visit with its −1 debit + notes + audit → passes at commit');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.complete43() || array[pg_temp.adj43('a43:1', 'M@A', 1, 'v43:1')]
                || pg_temp.full43(), pg_temp.c43('force_all')),
  'ok', 'AC-7 / O-2 (b): visit-linked +1 for a completed (served) visit with its −1 debit → passes at commit');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.complete43() || array[pg_temp.adj43('a43:1', 'M@A', 1, 'v43:1')]
                || pg_temp.full43() || pg_temp.c43('force_all'), pg_temp.bal43()),
  '15/1', 'AC-7: after the linked +1 M@A balance = 15 − 1 (debit) + 1 = 15, exactly one credit-back names the visit');

-- (17)–(22) trigger credit_ledger_reserved_types → 22023 ------------------------------------------------------------
select is(
  pg_temp.try43(array[pg_temp.c43('deact')], pg_temp.adj43('a43:1', 'M@A', 1)),
  pg_temp.c43('reserved'), 'AC-7: adjustment +1 at an inactive center → 22023 entry type reserved');
select is(
  pg_temp.try43(pg_temp.base43(), pg_temp.adj43('a43:1', 'M@A', 1, 'v43:1')),
  pg_temp.c43('reserved'), 'AC-7: visit-linked +1 for an active visit → 22023');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.cancel43(), pg_temp.adj43('a43:1', 'SM@A', 1, 'v43:1')),
  pg_temp.c43('reserved'), 'AC-7: visit-linked +1 on SM@A naming M@A''s cancelled visit (other membership) → 22023 (before the FK)');
select is(
  pg_temp.try43(pg_temp.base43('v43:1', 'M@A', 1, false) || pg_temp.cancel43(), pg_temp.adj43('a43:1', 'M@A', 1, 'v43:1')),
  pg_temp.c43('reserved'), 'AC-7: visit-linked +1 for a cancelled visit with no −1 debit of its own → 22023');
select is(
  pg_temp.try43(null, pg_temp.adj43('a43:1', 'M@A', 1, 'v43:x')),
  pg_temp.c43('reserved'), 'AC-7: visit-linked +1 naming an unknown visit → 22023 (before the FK)');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.cancel43(), pg_temp.adj43('a43:1', 'M@A', 2, 'v43:1')),
  pg_temp.c43('reserved'), 'AC-7: visit-linked +2 for a cancelled visit (trigger enabled) → 22023 (trigger before the CHECK)');

-- (23)–(25) index credit_ledger_one_credit_back_per_visit → 23505 ---------------------------------------------------
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.cancel43() || array[pg_temp.le43('r43:1', 'M@A', 'refund', 1, 'v43:1')],
                pg_temp.adj43('a43:1', 'M@A', 1, 'v43:1')),
  pg_temp.c43('one_back'), 'AC-7: refund then visit-linked adjustment for one visit → 23505 credit_ledger_one_credit_back_per_visit');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.cancel43() || array[pg_temp.adj43('a43:1', 'M@A', 1, 'v43:1')],
                pg_temp.le43('r43:1', 'M@A', 'refund', 1, 'v43:1')),
  pg_temp.c43('one_back'), 'AC-7: visit-linked adjustment then refund for one visit → 23505 credit_ledger_one_credit_back_per_visit');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.cancel43() || array[pg_temp.adj43('a43:1', 'M@A', 1, 'v43:1')],
                pg_temp.adj43('a43:2', 'M@A', 1, 'v43:1')),
  pg_temp.c43('one_back'), 'AC-7: two visit-linked adjustments for one visit → 23505 credit_ledger_one_credit_back_per_visit');

-- (26)–(34) CHECK credit_ledger_shape with credit_ledger_reserved_types disabled (in the case) → 23514 -------------
select is(
  pg_temp.try43(array[pg_temp.c43('disable')], pg_temp.adj43('a43:1', 'M@A', 101)),
  pg_temp.c43('shape'), 'AC-7 (trigger disabled): adjustment +101 → 23514 credit_ledger_shape');
select is(
  pg_temp.try43(array[pg_temp.c43('disable'), pg_temp.c43('disable_bi')], pg_temp.adj43('a43:1', 'M@A', -101)),
  pg_temp.c43('shape'), 'AC-7 (both BEFORE triggers disabled, so the 03 balance rule does not answer first): adjustment −101 → 23514 credit_ledger_shape');
select is(
  pg_temp.try43(array[pg_temp.c43('disable')], pg_temp.le43('a43:1', 'M@A', 'adjustment', 1, null, 's:M@A')),
  pg_temp.c43('shape'), 'AC-7 (trigger disabled): adjustment with a subscription_id → 23514 credit_ledger_shape');
select is(
  pg_temp.try43(array[pg_temp.c43('disable')], pg_temp.le43('a43:1', 'M@A', 'adjustment', 1, null, null, 'e:M@A:ob')),
  pg_temp.c43('shape'), 'AC-7 (trigger disabled): adjustment with a voids_entry_id → 23514 credit_ledger_shape');
select is(
  pg_temp.try43(array[pg_temp.c43('disable')], pg_temp.le43('a43:1', 'M@A', 'adjustment', 1, null, null, null, 'E2E-T43-0001')),
  pg_temp.c43('shape'), 'AC-7 (trigger disabled): adjustment with an order_ref → 23514 credit_ledger_shape');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.cancel43() || array[pg_temp.c43('disable')],
                pg_temp.adj43('a43:1', 'M@A', 2, 'v43:1')),
  pg_temp.c43('shape'), 'AC-7 (trigger disabled): visit-linked adjustment +2 → 23514 credit_ledger_shape');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.cancel43() || array[pg_temp.c43('disable')],
                pg_temp.adj43('a43:1', 'M@A', -1, 'v43:1')),
  pg_temp.c43('shape'), 'AC-7 (trigger disabled): visit-linked adjustment −1 → 23514 credit_ledger_shape');
select is(
  pg_temp.try43(array[pg_temp.c43('disable')], pg_temp.adj43('a43:1', 'M@A', 100)),
  'ok', 'control (trigger disabled): adjustment +100 with nothing else set passes the CHECK');
select is(
  pg_temp.try43(pg_temp.base43() || pg_temp.cancel43() || array[pg_temp.c43('disable')],
                pg_temp.adj43('a43:1', 'M@A', 1, 'v43:1')),
  'ok', 'control (trigger disabled): visit-linked adjustment +1 passes the CHECK');

-- (35)–(44) deferred credit_ledger_adjustment_complete → 23514 at commit ---------------------------------------------
select is(
  pg_temp.try43(array[pg_temp.adj43(), pg_temp.au43()], pg_temp.c43('force_adj')),
  pg_temp.c43('incomplete'), 'AC-7: adjustment with its credit.adjusted audit row but no notes row → 23514 at commit');
select is(
  pg_temp.try43(array[pg_temp.adj43(), pg_temp.nt43()], pg_temp.c43('force_adj')),
  pg_temp.c43('incomplete'), 'AC-7: adjustment with its notes row but no audit row → 23514 at commit');
select is(
  pg_temp.try43(array[pg_temp.adj43()], pg_temp.c43('force_adj')),
  pg_temp.c43('incomplete'), 'AC-7: adjustment with neither notes nor audit row → 23514 at commit');
select is(
  pg_temp.try43(array[pg_temp.adj43(), pg_temp.nt43('a43:1', 'M@A', null), pg_temp.au43()], pg_temp.c43('force_adj')),
  pg_temp.c43('incomplete'), 'AC-7: adjustment whose notes row has a null reason → 23514 at commit');
select is(
  pg_temp.try43(array[pg_temp.adj43(), pg_temp.nt43('a43:1', 'M@A', 'E2E t43 correction', 'staff', 'S'), pg_temp.au43()],
                pg_temp.c43('force_adj')),
  pg_temp.c43('incomplete'), 'AC-7: adjustment whose notes actor_role is staff (not an admin) → 23514 at commit');
select is(
  pg_temp.try43(array[pg_temp.adj43(), pg_temp.nt43('a43:1', 'M@A', 'E2E t43 correction', 'system', 'CA'), pg_temp.au43()],
                pg_temp.c43('force_adj')),
  pg_temp.c43('incomplete'), 'AC-7: adjustment whose notes actor_role is system → 23514 at commit');
select is(
  pg_temp.try43(array[pg_temp.adj43(), pg_temp.nt43('a43:1', 'M@A', 'E2E t43 correction', 'center_admin', 'M'),
                      pg_temp.au43()],
                pg_temp.c43('force_adj')),
  pg_temp.c43('incomplete'), 'AC-7 / D-41: adjustment whose notes actor_id = the entry''s user_id (own membership) → 23514 at commit');
select is(
  pg_temp.try43(array[pg_temp.adj43(), pg_temp.nt43(), pg_temp.au43('credit.refunded')], pg_temp.c43('force_adj')),
  pg_temp.c43('incomplete'), 'AC-7: adjustment whose audit row naming it has another action (credit.refunded) → 23514 at commit');
select is(
  pg_temp.try43(array[pg_temp.adj43(), pg_temp.nt43(), pg_temp.au43('credit.adjusted', 'ledger_entry', 'a43:2')],
                pg_temp.c43('force_adj')),
  pg_temp.c43('incomplete'), 'AC-7: adjustment whose credit.adjusted audit row names another object → 23514 at commit');
select is(
  pg_temp.try43(null, pg_temp.nt43('a43:2', 'M@A', 'E2E t43 self', 'self', 'M')),
  pg_temp.c43('notes_role'),
  'guard: a credit_ledger_notes row with actor_role self → 23514 credit_ledger_notes_actor_role_check (03; covers the "self" case)');

-- (45)–(46) the 03 rules still fire first (N1) -------------------------------------------------------------------
select is(
  pg_temp.try43(null, pg_temp.adj43('a43:1', 'MAB@A', -1)),
  pg_temp.c43('negative'),
  'AC-7: adjustment −1 on an empty wallet (MAB@A, 0) → 23514 would_go_negative (03 balance rule)');
select is(
  pg_temp.try43(array[pg_temp.c43('deact')], pg_temp.adj43('a43:1', 'MAB@A', -1)),
  pg_temp.c43('negative'),
  'AC-7 / N1: adjustment −1 on an empty wallet at an inactive center → would_go_negative first (before_insert before reserved_types)');

select * from finish();
rollback;
