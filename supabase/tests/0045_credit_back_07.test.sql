-- 07 step A4 (M2 parts 7–9): credit-back flags, queue_refund_visit and the two ledger_history columns (spec FR-2,
-- FR-2a, AC-3 cross-checks, AC-8, AC-9a; Test strategy §3 rows 3, 8, 9a; §5 privacy).
--   * FR-2: after a visit-linked adjustment of V, `refunded` is true for V in private.visit_refunded, my_visits,
--     staff_queue (current service day) and staff_unserved_visits (cancelled, last 7 days) — the last two through
--     private.queue_visit_extras (the T10-gated predicate change).
--   * AC-3: a later staff refund of V and a second linked adjustment → already_refunded {entryId = the adjustment};
--     a later cancel (with or without refund) → visit_not_active; ledger_history.visit_token_no of the adjustment.
--   * AC-9a: ledger_history.visit_status / visit_credit_returned per row type (null/null without a visit; debit of an
--     active, completed, cancelled-unrefunded, cancelled-refunded, cancelled-adjusted visit; refund and adjustment
--     rows), for the center admin and for the member (own rows only, exact lists); EXPLAIN of the
--     visit_credit_returned subquery uses the partial index credit_ledger_one_credit_back_per_visit.
--   * AC-8: the member reads the adjustment (type, quantity, token) and my_memberships.balance; the run's reason
--     marker QJW45 is only in admin reads (credit_ledger_notes), never in ledger_history, my_visits, my_memberships,
--     staff_queue or staff_unserved_visits (0038 pattern).
-- Fixtures: test-utils/isolation_prelude_05.psql + pg_temp.seed05() (+91 90000 030xx, in-transaction, rolled back,
-- H-1; no fixture user, center or wallet). Writes go through the real writers as service_role with service-role
-- claims, each followed by `set constraints all immediate` / `deferred` (H-4): queue_cancel_visit,
-- queue_advance_order, queue_refund_visit (S = staff@A) and admin_adjust_credits (CA = center_admin@A, A3).
-- Null-safe: every read goes through pg_temp.q05 (one not-ok line, never a file abort); a call that raises is
-- {"raised": sqlstate, "message": …} with its effects rolled back.
--
-- Red before A4 (expected, CI db):
--   * every visit_status / visit_credit_returned read: 42703 column "visit_status" does not exist;
--   * the flags after an adjustment: false where true is expected (05 predicate `entry_type = 'refund'`);
--   * the staff refund after an adjustment: {"raised":"23505", "message":"duplicate key value violates unique
--     constraint \"credit_ledger_one_credit_back_per_visit\""} instead of already_refunded (A-R10: the 05 handler finds
--     no refund and re-raises; any other 23505 is a wrong-reason red);
--   * the EXPLAIN line (42703 before A4).
-- Green on arrival (guards, listed in the handoff): both setup lines, the token line, the row guard, the second
-- adjustment and the cancels (A3 + unchanged 05 code), the AC-8 member reads, the privacy lines.
begin;
create extension if not exists pgtap with schema extensions;
select plan(37);

\ir test-utils/isolation_prelude_05.psql

select pg_temp.seed05();

-- helpers ------------------------------------------------------------------------------------------------------------
create function pg_temp.k45(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9045-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h45(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t45-request-' || p_n, 'UTF8')), 'hex') $$;

-- one statement returning one jsonb, as service_role with service-role claims, then the deferred checks forced and
-- deferred again as the owner; any error → {"raised": sqlstate, "message": …} with the call's effects rolled back
create function pg_temp.call45(p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  begin
    execute p_sql into r;
    perform set_config('role', 'none', true);
    set constraints all immediate;
    set constraints all deferred;
  exception when others then
    r := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;
create function pg_temp.cv45(p_n int, p_visit text, p_refund boolean) returns jsonb language sql as $$
  select pg_temp.call45(format(
    'select public.queue_cancel_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, %L::boolean)',
    pg_temp.fx('S'), pg_temp.k45(p_n), pg_temp.h45(p_n), pg_temp.fx(p_visit), 'E2E t45 staff cancel', p_refund)) $$;
create function pg_temp.rv45(p_n int, p_visit text) returns jsonb language sql as $$
  select pg_temp.call45(format(
    'select public.queue_refund_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
    pg_temp.fx('S'), pg_temp.k45(p_n), pg_temp.h45(p_n), pg_temp.fx(p_visit), 'E2E t45 staff refund')) $$;
create function pg_temp.adv45(p_n int, p_order text, p_expected text) returns jsonb language sql as $$
  select pg_temp.call45(format(
    'select public.queue_advance_order(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.order_state)',
    pg_temp.fx('S'), pg_temp.k45(p_n), pg_temp.h45(p_n), pg_temp.fx(p_order), p_expected)) $$;
-- 11 A5 (E-5): queued is left only through public.queue_start_order (S becomes the owner, then steps through ready)
create function pg_temp.st45(p_n int, p_order text) returns jsonb language sql as $$
  select pg_temp.call45(format('select public.queue_start_order(%L::uuid, %L::uuid, %L::text, %L::uuid)',
    pg_temp.fx('S'), pg_temp.k45(p_n), pg_temp.h45(p_n), pg_temp.fx(p_order))) $$;
-- CA adjusts +1 linked to a visit (A3 writer)
create function pg_temp.adj45(p_n int, p_m text, p_visit text, p_reason text) returns jsonb language sql as $$
  select pg_temp.call45(format(
    'select public.admin_adjust_credits(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, 1, %L::text, %L::uuid)',
    pg_temp.fx('CA'), pg_temp.k45(p_n), pg_temp.h45(p_n), pg_temp.fx('A'), pg_temp.fx(p_m), p_reason,
    pg_temp.fx(p_visit))) $$;

-- q05(sql) as a persona (as05: own live session), then back to the owner with no claims
create function pg_temp.r45(p_persona text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as05(p_persona);
  v := pg_temp.q05(p_sql);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- AC-9a: '<visit_status>/<visit_credit_returned>' of one ledger_history row, read as a persona
create function pg_temp.vc45(p_persona text, p_entry text) returns text language sql as $$
  select pg_temp.r45(p_persona, format(
    $q$ select coalesce(visit_status::text, '<null>') || '/' || coalesce(visit_credit_returned::text, '<null>')
          from public.ledger_history where id = %L $q$, pg_temp.fx(p_entry))) $$;

-- AC-9a: every ledger_history row the persona reads, as '<label>=<visit_status>/<visit_credit_returned>'
create function pg_temp.own45(p_persona text) returns text language sql as $$
  select pg_temp.r45(p_persona,
    $q$ select string_agg(pg_temp.lbl(id) || '=' || coalesce(visit_status::text, '<null>') || '/'
                          || coalesce(visit_credit_returned::text, '<null>'), ' ' order by pg_temp.lbl(id) collate "C")
          from public.ledger_history $q$) $$;

-- FR-2: the four flags of one visit: visit_refunded / staff_queue / staff_unserved_visits as S (staff@A), my_visits
-- as the visit's member
create function pg_temp.fl45(p_visit text, p_member text) returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_visit);
begin
  return format('vr=%s mv=%s sq=%s su=%s',
    pg_temp.r45('S', format('select private.visit_refunded(%L::uuid)::text', v_id)),
    pg_temp.r45(p_member, format('select refunded::text from public.my_visits where visit_id = %L', v_id)),
    pg_temp.r45('S', format('select refunded::text from public.staff_queue where visit_id = %L', v_id)),
    pg_temp.r45('S', format('select refunded::text from public.staff_unserved_visits where visit_id = %L', v_id)));
end $$;

-- setup A: S cancels XA2's active visit of today (no refund); S serves SM@A's shake to the end (visit completed)
create function pg_temp.setup45a() returns text language plpgsql as $$
declare r jsonb; v_shape text;
begin
  r := pg_temp.cv45(1, 'v5:XA2@A:now', false);
  if r ->> 'ok' is distinct from 'true' then return 'cancel v5:XA2@A:now: ' || r::text; end if;
  -- 11 A5 marker: before the cut-over (no queue_start_order, no ready) the setup walks the 05 path, so later rows'
  -- labels exist and the file never aborts on its setup
  if exists (select 1 from pg_constraint where conname = 'orders_owner_shape' and conrelid = 'public.orders'::regclass) then
    r := pg_temp.st45(2, 'o5:SM@A:now:shake');
    if r ->> 'ok' is distinct from 'true' then return 'start SM shake: ' || r::text; end if;
    r := pg_temp.adv45(3, 'o5:SM@A:now:shake', 'preparing');
    if r ->> 'ok' is distinct from 'true' then return 'step SM shake preparing: ' || r::text; end if;
    r := pg_temp.adv45(4, 'o5:SM@A:now:shake', 'ready');
    if r ->> 'ok' is distinct from 'true' then return 'step SM shake ready: ' || r::text; end if;
  else
    r := pg_temp.adv45(2, 'o5:SM@A:now:shake', 'queued');
    if r ->> 'ok' is distinct from 'true' then return 'pre-A5 advance SM shake queued: ' || r::text; end if;
    r := pg_temp.adv45(3, 'o5:SM@A:now:shake', 'preparing');
    if r ->> 'ok' is distinct from 'true' then return 'pre-A5 advance SM shake preparing: ' || r::text; end if;
  end if;
  perform set_config('role', 'none', true);
  select string_agg(format('%s=%s/%s', x.label, v.status, coalesce(v.end_reason::text, '-')), ' ' order by x.label)
    into v_shape
    from (values ('v5:XA2@A:now'), ('v5:SM@A:now')) as x(label)
    join public.visits v on v.id = pg_temp.fx(x.label);
  if v_shape is distinct from 'v5:SM@A:now=completed/served v5:XA2@A:now=cancelled/staff_cancelled' then
    return 'visit shapes: ' || coalesce(v_shape, '<none>');
  end if;
  return 'ok';
end $$;

-- setup B: CA adjusts +1 linked to V1 = v5:XA2@A:now (cancelled today), v5:XA@A:d6 (cancelled day_closed, d−6) and
-- v5:SM@A:now (completed today); registers the entries as e45:<visit>:adj
create function pg_temp.setup45b() returns text language plpgsql as $$
declare r jsonb; x record;
begin
  for x in select * from (values (11, 'm:XA2@A', 'v5:XA2@A:now', 'e45:XA2@A:now:adj', 5),
                                 (12, 'm:XA@A',  'v5:XA@A:d6',   'e45:XA@A:d6:adj',   8),
                                 (13, 'm:SM@A',  'v5:SM@A:now',  'e45:SM@A:now:adj',  1)) as t(n, m, v, lbl, bal)
  loop
    r := pg_temp.adj45(x.n, x.m, x.v, 'E2E t45 credit back QJW45');
    if (r - 'entryId') is distinct from jsonb_build_object('ok', true, 'balance', x.bal, 'visitId', pg_temp.fx(x.v)) then
      return x.lbl || ': ' || r::text;
    end if;
    perform set_config('role', 'none', true);
    insert into pg_temp.iso_fx (label, id) values (x.lbl, (r ->> 'entryId')::uuid);
  end loop;
  return 'ok';
end $$;

-- the visit_credit_returned subquery plan as the owner, seqscan off (the partial index must be usable: its predicate
-- equals the subquery's); any error → '<sqlstate> <message>'
create function pg_temp.explain45() returns text language plpgsql as $$
declare l text; v text := '';
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  begin
    -- owner 13 Dec 10:58 (spec §9 #18): the tables the view and its subquery read are analysed first, and bitmap
    -- scans, hash/merge joins and sorts are off locally, so the plan is the per-row probe on small CI data
    analyze public.credit_ledger, public.visits;
    perform set_config('enable_seqscan', 'off', true);
    perform set_config('enable_bitmapscan', 'off', true);
    perform set_config('enable_hashjoin', 'off', true);
    perform set_config('enable_mergejoin', 'off', true);
    perform set_config('enable_sort', 'off', true);
    for l in execute format('explain (costs off) select visit_credit_returned from public.ledger_history where id = %L',
                            pg_temp.fx('e5:XA2@A:now:d')) loop
      v := v || l || E'\n';
    end loop;
    perform set_config('enable_seqscan', 'on', true);
    perform set_config('enable_bitmapscan', 'on', true);
    perform set_config('enable_hashjoin', 'on', true);
    perform set_config('enable_mergejoin', 'on', true);
    perform set_config('enable_sort', 'on', true);
  exception when others then
    v := sqlstate || ' ' || sqlerrm;
  end;
  return v;
end $$;

-- ===================================================================================================================
-- Setup A (1, guard: 05 writers only)
select is(pg_temp.setup45a(), 'ok',
  'setup: S cancels v5:XA2@A:now (no refund) → cancelled/staff_cancelled; S serves SM@A''s shake → v5:SM@A:now completed/served (real 05 writers)');

-- AC-9a before any adjustment, read as CA (8) -------------------------------------------------------------------------
select is(pg_temp.vc45('CA', x.e), x.want,
          format('AC-9a ledger_history visit_status/visit_credit_returned as CA — %s: %s', x.e, x.what))
  from (values
    (1, 'e5:XA@A:ob',        '<null>/<null>',  'opening balance, no visit → null/null'),
    (2, 'e:M@A:g',           '<null>/<null>',  'grant, no visit → null/null'),
    (3, 'e5:XA@A:y:d',       'active/false',   'debit of an ACTIVE visit → active/false'),
    (4, 'e5:SM@A:now:d',     'completed/false', 'debit of a COMPLETED visit, no credit back yet → completed/false'),
    (5, 'e5:XA@A:d7:d',      'cancelled/false', 'debit of a cancelled, unrefunded visit → cancelled/false'),
    (6, 'e5:XA2@A:now:d',    'cancelled/false', 'debit of the just-cancelled V1, before its adjustment → cancelled/false'),
    (7, 'e5:XA2@A:r:d',      'cancelled/true',  'debit of a cancelled, REFUNDED visit → cancelled/true'),
    (8, 'e5:XA2@A:r:refund', 'cancelled/true',  'the refund row itself (it names the visit) → cancelled/true')
  ) as x(i, e, want, what) order by x.i;

-- Setup B (1, guard: A3 writer)
select is(pg_temp.setup45b(), 'ok',
  'setup: CA adjusts +1 linked to V1 v5:XA2@A:now (balance 4 → 5), v5:XA@A:d6 (7 → 8) and v5:SM@A:now (0 → 1) via admin_adjust_credits');

-- AC-9a after the adjustments, read as CA (6) -------------------------------------------------------------------------
select is(pg_temp.vc45('CA', x.e), x.want,
          format('AC-9a ledger_history visit_status/visit_credit_returned as CA — %s: %s', x.e, x.what))
  from (values
    (1, 'e5:XA2@A:now:d',    'cancelled/true',  'debit of a cancelled visit with a linked ADJUSTMENT → cancelled/true'),
    (2, 'e45:XA2@A:now:adj', 'cancelled/true',  'the adjustment row itself → cancelled/true'),
    (3, 'e5:XA@A:d6:d',      'cancelled/true',  'debit of the adjusted day_closed visit of d−6 → cancelled/true'),
    (4, 'e5:SM@A:now:d',     'completed/true',  'debit of the adjusted COMPLETED visit → completed/true'),
    (5, 'e45:SM@A:now:adj',  'completed/true',  'the adjustment of the completed visit → completed/true'),
    (6, 'e5:XA@A:d7:d',      'cancelled/false', 'an untouched cancelled visit stays cancelled/false')
  ) as x(i, e, want, what) order by x.i;

-- AC-3: ledger_history.visit_token_no of the adjustments (1, guard: 04 column) --------------------------------------
select is(pg_temp.r45('CA', $q$ select string_agg(pg_temp.lbl(id) || '=' || coalesce(visit_token_no::text, '<null>'), ' '
                                                    order by pg_temp.lbl(id) collate "C")
                                   from public.ledger_history where entry_type = 'adjustment' $q$),
  'e45:SM@A:now:adj=2 e45:XA2@A:now:adj=1 e45:XA@A:d6:adj=6',
  'AC-3 ledger_history.visit_token_no of each linked adjustment = its visit''s token (V1 1, d6 6, SM 2), as CA');

-- FR-2 / AC-3: credit-back flags after a linked adjustment (3) -----------------------------------------------------
select is(pg_temp.fl45('v5:XA2@A:now', 'XA2'), 'vr=true mv=true sq=true su=true',
  'FR-2 V1 (cancelled today) with a linked adjustment: visit_refunded, my_visits, staff_queue, staff_unserved_visits all refunded = true');
select is(pg_temp.fl45('v5:XA@A:d6', 'XA'), 'vr=true mv=true sq=<no row> su=true',
  'FR-2 v5:XA@A:d6 (cancelled d−6) with a linked adjustment: visit_refunded, my_visits, staff_unserved_visits true; not in staff_queue (current day only)');
select is(pg_temp.fl45('v5:SM@A:now', 'SM'), 'vr=true mv=true sq=true su=<no row>',
  'FR-2 v5:SM@A:now (completed today) with a linked adjustment: visit_refunded, my_visits, staff_queue true; not in staff_unserved_visits (not cancelled)');

-- AC-3: queue_refund_visit after a linked adjustment (2 + 1 guard) ----------------------------------------------------
select is(pg_temp.rv45(21, 'v5:XA2@A:now'),
  jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', pg_temp.fx('e45:XA2@A:now:adj')),
  'AC-3 S refunds V1 after its linked adjustment → already_refunded {entryId = the adjustment} (before A4: 23505 on credit_ledger_one_credit_back_per_visit)');
select is(pg_temp.rv45(22, 'v5:XA@A:d6'),
  jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', pg_temp.fx('e45:XA@A:d6:adj')),
  'AC-3 S refunds v5:XA@A:d6 after its linked adjustment → already_refunded {entryId = the adjustment} (before A4: 23505 on credit_ledger_one_credit_back_per_visit)');
select is((select format('V1=%s d6=%s',
                         count(*) filter (where e.visit_id = pg_temp.fx('v5:XA2@A:now')),
                         count(*) filter (where e.visit_id = pg_temp.fx('v5:XA@A:d6')))
             from public.credit_ledger e where e.entry_type in ('refund', 'adjustment')),
  'V1=1 d6=1',
  'AC-3 guard (owner): after the staff refund attempts each visit still has exactly one credit-back row (the adjustment)');

-- AC-3: second linked adjustment; later cancels (2, guards: A3 / unchanged 05 code) ----------------------------------
select is(pg_temp.adj45(31, 'm:XA2@A', 'v5:XA2@A:now', 'E2E t45 second credit back'),
  jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', pg_temp.fx('e45:XA2@A:now:adj')),
  'AC-3 a second linked adjustment naming V1 (new key) → already_refunded {entryId = the first adjustment}');
select is(jsonb_build_array(pg_temp.cv45(41, 'v5:XA2@A:now', false), pg_temp.cv45(42, 'v5:XA2@A:now', true),
                            pg_temp.cv45(43, 'v5:SM@A:now', false), pg_temp.cv45(44, 'v5:SM@A:now', true)),
  jsonb_build_array(
    jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', 'cancelled', 'endReason', 'staff_cancelled'),
    jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', 'cancelled', 'endReason', 'staff_cancelled'),
    jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', 'completed', 'endReason', 'served'),
    jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', 'completed', 'endReason', 'served')),
  'AC-3 (T-9) a later staff cancel of an adjusted visit, without and with refund → visit_not_active (V1 cancelled, SM completed)');

-- AC-8: the member reads the adjustment and the balance (2, guards) -------------------------------------------------
select is(pg_temp.r45('XA2', format($q$ select format('%%s/%%s/%%s', entry_type, quantity, visit_token_no)
                                          from public.ledger_history where id = %L $q$, pg_temp.fx('e45:XA2@A:now:adj'))),
  'adjustment/1/1',
  'AC-8 XA2 reads the adjustment in ledger_history: type adjustment, quantity 1, visit_token_no 1');
select is(pg_temp.r45('XA2', format($q$ select balance::text from public.my_memberships where membership_id = %L $q$,
                                    pg_temp.fx('m:XA2@A'))),
  '5',
  'AC-8 XA2''s my_memberships.balance reflects the adjustment (4 → 5)');

-- AC-9a: a member reads the two columns for own rows only, exact lists (2) ------------------------------------------
select is(pg_temp.own45('XA2'),
  'e45:XA2@A:now:adj=cancelled/true e5:XA2@A:now:d=cancelled/true e5:XA2@A:ob=<null>/<null> e5:XA2@A:r:d=cancelled/true e5:XA2@A:r:refund=cancelled/true',
  'AC-9a XA2 reads exactly its own 5 ledger_history rows with visit_status/visit_credit_returned (adjusted, refunded, no visit)');
select is(pg_temp.own45('XA'),
  'e45:XA@A:d6:adj=cancelled/true e5:XA@A:d6:d=cancelled/true e5:XA@A:d7:d=cancelled/false e5:XA@A:ob=<null>/<null> e5:XA@A:y:d=active/false',
  'AC-9a XA reads exactly its own 5 ledger_history rows (adjusted, unrefunded, active, no visit); none of XA2''s');

-- privacy: the reason marker QJW45 only in admin reads (7, guards; 0038 pattern) -----------------------------------
select is((select format('notes=%s audit=%s',
                         (select count(*) from public.credit_ledger_notes where reason like '%QJW45%'),
                         (select count(*) from public.audit_events where reason like '%QJW45%'))),
  'notes=3 audit=3',
  'control (owner): the reason marker QJW45 is stored once per adjustment in credit_ledger_notes and audit_events');
select is(pg_temp.r45('CA', $q$ select count(*)::text from public.credit_ledger_notes where reason like '%QJW45%' $q$),
  '3',
  'AC-8 privacy: CA (admin read) reads the 3 reasons with the marker in credit_ledger_notes');
create function pg_temp.reason45() returns setof text language plpgsql as $$
declare p text;
begin
  foreach p in array array['XA2', 'XA', 'SM'] loop
    return next is(pg_temp.r45(p, $q$ select format('ledger_history=%s my_visits=%s my_memberships=%s',
        (select count(*) from public.ledger_history q where row_to_json(q)::text like '%QJW45%'),
        (select count(*) from public.my_visits q where row_to_json(q)::text like '%QJW45%'),
        (select count(*) from public.my_memberships q where row_to_json(q)::text like '%QJW45%')) $q$),
      'ledger_history=0 my_visits=0 my_memberships=0',
      format('AC-8 privacy: reason marker never in ledger_history, my_visits, my_memberships as %s (member)', p));
  end loop;
  foreach p in array array['S', 'CA'] loop
    return next is(pg_temp.r45(p, $q$ select format('staff_queue=%s staff_unserved_visits=%s ledger_history=%s',
        (select count(*) from public.staff_queue q where row_to_json(q)::text like '%QJW45%'),
        (select count(*) from public.staff_unserved_visits q where row_to_json(q)::text like '%QJW45%'),
        (select count(*) from public.ledger_history q where row_to_json(q)::text like '%QJW45%')) $q$),
      'staff_queue=0 staff_unserved_visits=0 ledger_history=0',
      format('AC-8 privacy: reason marker never in staff_queue, staff_unserved_visits, ledger_history as %s', p));
  end loop;
end $$;
select * from pg_temp.reason45();

-- AC-9a plan: the visit_credit_returned subquery probes credit_ledger_one_credit_back_per_visit (1) ----------------
select matches(pg_temp.explain45(),
  'credit_ledger_one_credit_back_per_visit[^\n]*\n\s+Index Cond: \(visit_id = ',
  'AC-9a EXPLAIN of ledger_history.visit_credit_returned over a visit row: an index probe on credit_ledger_one_credit_back_per_visit (Index Cond on visit_id; enable_seqscan off, the partial index predicate equals the subquery''s)');

select * from finish();
rollback;
