-- 04 step A7 (M2 part 2): public.member_check_in, steps 0–7. Spec: Data model → M2 functions (signature, steps
-- table, ok response), API → Error codes (HTTP column is the Edge Function's; "Stored" column = idempotency row),
-- AC-1, AC-2 (P1/P2/P3 + reconciliation), AC-3, AC-4, AC-5 (+ check-order matrix), AC-6 (menu_item_unavailable),
-- AC-7, AC-9, AC-12 (pin_change_required; no session cases: the A1 probe was green, D-51 not needed), AC-13,
-- AC-16, O-9; D-22 (authZ + mutation + exactly one audit row + idempotency in one transaction), D-23, D-03.
-- Signature (spec M2, no p_session_id):
--   public.member_check_in(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_slug text,
--       p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid, p_shake_id uuid,
--       p_scan_to_submit_ms integer) returns jsonb
-- Calls run as service_role with service-role claims (as member-checkin will; pg_temp.ck_call), so a body that
-- reads auth.uid() instead of p_actor fails here. Refusals must RETURN {"ok":false,"code":…[, extras]}, exactly
-- the spec body (`{ok:false, code, centerName?, balance?, visitId?, tokenNo?}`, extras per the codes table).
-- Every call is checked with its row deltas [visits, orders, credit_ledger, audit_events, idempotency_keys]:
--   accepted           [1,2,1,1,1]
--   stored refusal     [0,0,0,0,1]  (after idem_claim: membership_paused, no_credits, active_visit_exists,
--                                    menu_item_unavailable)
--   not stored         [0,0,0,0,0]  (steps 0, 2, 3: invalid_request, pin_change_required, center_not_found,
--                                    center_inactive, not_member, shake_required, invalid_order; and every replay /
--                                    idempotency_conflict)
-- so the 0-row deltas are guards beside the exact code assertions.
-- I-3 / H-4: every group of accepted calls is followed by pg_temp.ck_check (lives_ok `set constraints
-- public.visits_complete immediate`, then `… deferred` again), so an incomplete visit (missing order or debit)
-- fails in this file, not only at commit (the file rolls back).
-- Fixtures (H-1): test-utils/isolation_prelude_03.psql (personas M, MAB, M2 (paused), S, SM, CA, CB, PA, T (PIN
-- pending), MC (member@C inactive); centers A, B active, C inactive; +91 90000 030xx) and
-- test-utils/checkin_prelude_04.psql (fresh pgTAP members +91 90000 03020–03045, each with its own opening balance
-- = "own grant", one check-in scenario per member (H-2/O-5); centers D (Pacific/Kiritimati), E, F; menus written as
-- the owner). AC-2's "e2e-center / e2e-center-b" are the fixture centers of the fn/pw suites; the pgTAP stack has no
-- fixtures, so P1/P2/P3 run at A and B. Everything is rolled back; fixture wallets 10/5/3 are never touched
-- (last case).
-- Red before A7 (A3–A6 built): the first pg_temp.ck_call (AC-1) aborts the file with 42883
--   function public.member_check_in(uuid, uuid, text, text, uuid, boolean, uuid, uuid, integer) does not exist
-- (ck_call re-raises a missing function: structural red, not a business result). Nothing before it needs A7.
begin;
create extension if not exists pgtap with schema extensions;
select plan(133);

\ir test-utils/isolation_prelude_03.psql
\ir test-utils/checkin_prelude_04.psql

-- results of each call, by name: {"r": response, "d": deltas}
create temp table t26_r (name text primary key, j jsonb);
create function pg_temp.j26(p_name text) returns jsonb language sql stable as $$
  select j from pg_temp.t26_r where name = p_name $$;
create function pg_temp.r26(p_name text) returns jsonb language sql stable as $$
  select j->'r' from pg_temp.t26_r where name = p_name $$;
-- the first response of a replay series, only if it is a jsonb object with ok / code; otherwise a sentinel that
-- no response equals (so a replay case can never pass against a missing or empty first response)
create function pg_temp.first26(p_name text) returns jsonb language sql stable as $$
  select case when jsonb_typeof(j->'r') = 'object' and (j->'r' ? 'ok') and not (j->'r' ? 'raised')
              then j->'r' else jsonb_build_object('no_first_response', p_name) end
    from pg_temp.t26_r where name = p_name $$;
-- expected {r, d} pair
create function pg_temp.rd(p_r jsonb, p_d jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('r', p_r, 'd', p_d) $$;
-- {ok, balance, d} of a result (accepted calls)
create function pg_temp.okd(p_name text) returns jsonb language sql stable as $$
  select jsonb_build_object('ok', j->'r'->'ok', 'balance', j->'r'->'balance', 'd', j->'d')
    from pg_temp.t26_r where name = p_name $$;
create function pg_temp.okb(p_balance int) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', true, 'balance', p_balance, 'd', '[1,2,1,1,1]'::jsonb) $$;
-- sorted keys of a jsonb object (null for anything else); the body minus acceptedAt (null unless an object)
create function pg_temp.keys26(p jsonb) returns text[] language sql immutable as $$
  select case when jsonb_typeof(p) = 'object'
              then array(select k from jsonb_object_keys(p) k order by k collate "C") end $$;
create function pg_temp.minus_at(p jsonb) returns jsonb language sql immutable as $$
  select case when jsonb_typeof(p) = 'object' then p - 'acceptedAt' end $$;
-- safe casts (a malformed field is a failed case, not an aborted file)
create function pg_temp.t26_uuid(p text) returns uuid language plpgsql immutable as $$
begin return p::uuid; exception when others then return null; end $$;
create function pg_temp.t26_int(p text) returns int language plpgsql immutable as $$
begin return p::int; exception when others then return null; end $$;
create function pg_temp.t26_ts(p text) returns timestamptz language plpgsql stable as $$
begin return p::timestamptz; exception when others then return null; end $$;
-- my_memberships.balance as the member (RLS, own session)
create function pg_temp.t26_mine(p_user uuid, p_center uuid) returns int language plpgsql as $$
declare v int;
begin
  perform pg_temp.ck_as(p_user);
  select m.balance into v from public.my_memberships m where m.center_id = p_center;
  perform pg_temp.ck_owner();
  return v;
end $$;
-- member_roster.balance as the owner
create function pg_temp.t26_roster(p_membership uuid) returns int language plpgsql as $$
begin
  return (select r.balance from public.member_roster r where r.id = p_membership);
end $$;
-- one my_visits row of the member at a center, as the member: tea_label|temperature_label|shake_label|tea_state|
-- shake_state|token_no|status|surprise
create function pg_temp.t26_myvisit(p_user uuid, p_center uuid) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_as(p_user);
  select string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s', w.tea_label, w.temperature_label, w.shake_label, w.tea_state,
                           w.shake_state, w.token_no, w.status, w.surprise), ',')
    into v from public.my_visits w where w.center_id = p_center;
  perform pg_temp.ck_owner();
  return v;
end $$;
-- a persona's own membership (O-9 / D-40), owner insert with its profile phone, opening balance p_balance
create function pg_temp.t26_own(p_persona text, p_center text, p_balance int) returns void language plpgsql as $$
declare v uuid := md5('e2e-ck4-own-' || p_persona || '@' || p_center)::uuid;
begin
  insert into public.center_memberships
    (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
     consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
  select v, p.id, pg_temp.ck(p_center), p.phone_e164, p.display_name || ' Own', 'active', null,
         now(), '00000000-0000-4000-8000-0000000030ff', 'system', 'r1-draft', '00000000-0000-4000-8000-0000000030ff'
    from public.profiles p where p.id = pg_temp.ck(p_persona);
  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity)
  values (v, pg_temp.ck(p_persona), pg_temp.ck(p_center), 'opening_balance', p_balance);
  insert into pg_temp.ck_fx (label, id) values ('m:' || p_persona || '@' || p_center, v);
end $$;

-- setup (owner) --------------------------------------------------------------------------------------------------
create temp table t26_fixture (w text);
insert into pg_temp.t26_fixture select pg_temp.ck_fixture_wallets();
-- the 03 personas and centers under their 03 labels
insert into pg_temp.ck_fx (label, id)
select f.label, f.id from pg_temp.iso_fx f
 where f.label in ('M', 'MAB', 'M2', 'S', 'SM', 'CA', 'CB', 'PA', 'T', 'MC', 'A', 'B', 'C',
                   'm:M@A', 'm:MAB@A', 'm:MAB@B', 'm:M2@A', 'm:SM@A', 'm:T@A', 'm:MC@C');
do $$
begin
  perform pg_temp.ck_center('D', 'e2e-ck4-d', 'E2E Ck4 D', 'Pacific/Kiritimati', true);
  perform pg_temp.ck_center('E', 'e2e-ck4-e', 'E2E Ck4 E', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('F', 'e2e-ck4-f', 'E2E Ck4 F', 'Asia/Kolkata', true);
  -- A: 2 active flavors + 1 inactive, 1 active temperature + 1 inactive, 1 active shake + 1 inactive
  perform pg_temp.ck_item('A', 'tea',      'tea_flavor',      'e2e-ck4-ginger',  'E2E Ck4 Ginger',  true);
  perform pg_temp.ck_item('A', 'tea2',     'tea_flavor',      'e2e-ck4-lemon',   'E2E Ck4 Lemon',   true);
  perform pg_temp.ck_item('A', 'teaoff',   'tea_flavor',      'e2e-ck4-mint',    'E2E Ck4 Mint',    false);
  perform pg_temp.ck_item('A', 'hot',      'tea_temperature', 'e2e-ck4-warm',    'E2E Ck4 Warm',    true);
  perform pg_temp.ck_item('A', 'hotoff',   'tea_temperature', 'e2e-ck4-iced',    'E2E Ck4 Iced',    false);
  perform pg_temp.ck_item('A', 'shake',    'shake',           'e2e-ck4-vanilla', 'E2E Ck4 Vanilla', true);
  perform pg_temp.ck_item('A', 'shakeoff', 'shake',           'e2e-ck4-mango',   'E2E Ck4 Mango',   false);
  perform pg_temp.ck_item('B', 'tea',      'tea_flavor',      'e2e-ck4-ginger',  'E2E Ck4 Ginger B',  true);
  perform pg_temp.ck_item('B', 'hot',      'tea_temperature', 'e2e-ck4-warm',    'E2E Ck4 Warm B',    true);
  perform pg_temp.ck_item('B', 'shake',    'shake',           'e2e-ck4-vanilla', 'E2E Ck4 Vanilla B', true);
  perform pg_temp.ck_item('C', 'tea',      'tea_flavor',      'e2e-ck4-ginger',  'E2E Ck4 Ginger C',  true);
  perform pg_temp.ck_item('C', 'hot',      'tea_temperature', 'e2e-ck4-warm',    'E2E Ck4 Warm C',    true);
  perform pg_temp.ck_item('C', 'shake',    'shake',           'e2e-ck4-vanilla', 'E2E Ck4 Vanilla C', true);
  perform pg_temp.ck_item('D', 'tea',      'tea_flavor',      'e2e-ck4-tulsi',   'E2E Ck4 Tulsi',   true);
  perform pg_temp.ck_item('D', 'hot',      'tea_temperature', 'e2e-ck4-hot',     'E2E Ck4 Hot',     true);
  perform pg_temp.ck_item('D', 'shake',    'shake',           'e2e-ck4-cocoa',   'E2E Ck4 Cocoa',   true);
  -- E: exactly one active flavor (Surprise me resolves to it); F: no active flavor
  perform pg_temp.ck_item('E', 'tea',      'tea_flavor',      'e2e-ck4-mint',    'E2E Ck4 Mint E',  true);
  perform pg_temp.ck_item('E', 'teaoff',   'tea_flavor',      'e2e-ck4-lemon',   'E2E Ck4 Lemon E', false);
  perform pg_temp.ck_item('E', 'hot',      'tea_temperature', 'e2e-ck4-warm',    'E2E Ck4 Warm E',  true);
  perform pg_temp.ck_item('E', 'shake',    'shake',           'e2e-ck4-vanilla', 'E2E Ck4 Vanilla E', true);
  perform pg_temp.ck_item('F', 'teaoff',   'tea_flavor',      'e2e-ck4-ginger',  'E2E Ck4 Ginger F', false);
  perform pg_temp.ck_item('F', 'hot',      'tea_temperature', 'e2e-ck4-warm',    'E2E Ck4 Warm F',  true);
  perform pg_temp.ck_item('F', 'shake',    'shake',           'e2e-ck4-vanilla', 'E2E Ck4 Vanilla F', true);
  -- members: one scenario each (H-2)
  perform pg_temp.ck_member(20, 'D', 3);             -- AC-1
  perform pg_temp.ck_member(21, 'A', 3);             -- AC-2 P1 (A and B, 3 each)
  perform pg_temp.ck_member(21, 'B', 3);
  perform pg_temp.ck_member(22, 'A', 1);             -- AC-2 P2 (1)
  perform pg_temp.ck_member(23, 'A', 0);             -- AC-2 P3 (membership, no credit)
  perform pg_temp.ck_member(24, 'A', 3);             -- AC-3 same key
  perform pg_temp.ck_member(25, 'A', 3);             -- AC-3/AC-7 Surprise replay
  perform pg_temp.ck_member(26, 'A', 3);             -- AC-3 same key, other actor
  perform pg_temp.ck_member(27, 'A', 3);             -- AC-4 (A and B)
  perform pg_temp.ck_member(27, 'B', 3);
  perform pg_temp.ck_member(28, 'C', 3, 'paused');   -- AC-5 order: inactive center + paused
  perform pg_temp.ck_member(29, 'A', 0, 'paused');   -- AC-5 order: paused + 0; stored refusal replay
  perform pg_temp.ck_member(30, 'A', 3);             -- AC-5 order: paused + active visit
  perform pg_temp.ck_member(31, 'A', 3);             -- AC-6 menu_item_unavailable
  perform pg_temp.ck_member(32, 'E', 3);             -- AC-7 one active flavor
  perform pg_temp.ck_member(33, 'F', 3);             -- AC-7 no active flavor
  for i in 34..39 loop
    perform pg_temp.ck_member(i, 'A', 1);            -- AC-7 Surprise ∈ active flavors of A
  end loop;
  perform pg_temp.ck_member(40, 'A', 3);             -- AC-9 (A 3, B 2)
  perform pg_temp.ck_member(40, 'B', 2);
  for i in 41..45 loop
    perform pg_temp.ck_member(i, 'B', 1);            -- AC-16
  end loop;
  -- O-9 / D-40: own memberships of admins
  perform pg_temp.t26_own('CA', 'A', 2);
  perform pg_temp.t26_own('PA', 'A', 2);
  perform pg_temp.t26_own('PA', 'C', 2);
end $$;

-- AC-1 accepted (D, Pacific/Kiritimati, fresh center: token 1) (20) -----------------------------------------------
insert into pg_temp.t26_r values ('ac1', pg_temp.ck_run(pg_temp.ck_ci('u20', 100, 'D', 'tea', 'hot', 'shake', false, 4200)));
select is(pg_temp.j26('ac1')->'d', pg_temp.ck_accept(),
  'AC-1 accepted: Δ visits +1, orders +2, credit_ledger +1, audit_events +1, idempotency_keys +1');
select is(pg_temp.r26('ac1')->'ok', 'true'::jsonb, 'AC-1 accepted: ok = true');
select is(pg_temp.keys26(pg_temp.r26('ac1')),
  array['acceptedAt', 'balance', 'centerId', 'centerName', 'ok', 'serviceDay', 'shake', 'tea', 'tokenNo', 'visitId'],
  'AC-1 body keys exactly {ok, visitId, centerId, centerName, tokenNo, serviceDay, acceptedAt, balance, tea, shake}');
select is(pg_temp.keys26(pg_temp.r26('ac1')->'tea'),
  array['flavorId', 'label', 'orderId', 'state', 'surprise', 'temperatureLabel'],
  'AC-1 body tea keys exactly {orderId, state, flavorId, label, temperatureLabel, surprise}');
select is(pg_temp.keys26(pg_temp.r26('ac1')->'shake'),
  array['label', 'orderId', 'shakeId', 'state'],
  'AC-1 body shake keys exactly {orderId, state, shakeId, label}');
select is(pg_temp.minus_at(pg_temp.r26('ac1')),
  coalesce(pg_temp.ck_expect_ok(pg_temp.ck_visit(pg_temp.ck('u20'), pg_temp.ck('D'))), '{"no_visit_written": true}'::jsonb),
  'AC-1 body values = the rows written (visitId, centerId, centerName, tokenNo, serviceDay, balance = SUM, tea, shake)');
select ok(pg_temp.t26_ts(pg_temp.r26('ac1')->>'acceptedAt') = now()
          and pg_temp.t26_ts(pg_temp.r26('ac1')->>'acceptedAt')
              = (select v.accepted_at from public.visits v where v.id = pg_temp.ck_visit(pg_temp.ck('u20'), pg_temp.ck('D'))),
  'AC-1 acceptedAt = visits.accepted_at = now() (the transaction start; the debit rule needs it)');
select is(
  (select string_agg(format('m=%s u=%s c=%s status=%s token=%s day=%s at_now=%s ended_null=%s ms=%s req=%s',
                            v.membership_id = pg_temp.ck('m20@D'), v.user_id = pg_temp.ck('u20'), v.center_id = pg_temp.ck('D'),
                            v.status, v.token_no, v.service_day = (now() at time zone 'Pacific/Kiritimati')::date,
                            v.accepted_at = now(), v.ended_at is null, v.scan_to_submit_ms, v.request_id = pg_temp.ck_k(100)), ',')
     from public.visits v where v.user_id = pg_temp.ck('u20')),
  'm=t u=t c=t status=active token=1 day=t at_now=t ended_null=t ms=4200 req=t',
  'AC-1 one visit: membership/user/center, active, token 1, service_day = D-local date (Pacific/Kiritimati), request_id = key, scan_to_submit_ms stored');
select is(
  (select string_agg(format('state=%s item=%s code=%s label=%s temp=%s tcode=%s tlabel=%s surprise=%s queued=%s',
                            o.state, o.item_id = pg_temp.ck('D:tea'), o.item_code, o.item_label, o.temperature_id = pg_temp.ck('D:hot'),
                            o.temperature_code, o.temperature_label, o.surprise, o.queued_at is not null), ',')
     from public.orders o where o.user_id = pg_temp.ck('u20') and o.kind = 'tea'),
  'state=queued item=t code=e2e-ck4-tulsi label=E2E Ck4 Tulsi temp=t tcode=e2e-ck4-hot tlabel=E2E Ck4 Hot surprise=f queued=t',
  'AC-1 tea order: queued, flavor + temperature snapshotted (id, code, label), surprise false, queued_at set');
select is(
  (select string_agg(format('state=%s item=%s code=%s label=%s temp_null=%s surprise=%s queued_null=%s',
                            o.state, o.item_id = pg_temp.ck('D:shake'), o.item_code, o.item_label,
                            o.temperature_id is null and o.temperature_code is null and o.temperature_label is null,
                            o.surprise, o.queued_at is null), ',')
     from public.orders o where o.user_id = pg_temp.ck('u20') and o.kind = 'shake'),
  'state=locked item=t code=e2e-ck4-cocoa label=E2E Ck4 Cocoa temp_null=t surprise=f queued_null=t',
  'AC-1 shake order: locked, shake snapshotted (id, code, label), no temperature, queued_at null');
select is(
  (select string_agg(format('type=%s qty=%s visit=%s user=%s center=%s sub_null=%s void_null=%s ref_null=%s',
                            e.entry_type, e.quantity, e.visit_id = pg_temp.ck_visit(pg_temp.ck('u20'), pg_temp.ck('D')),
                            e.user_id = pg_temp.ck('u20'), e.center_id = pg_temp.ck('D'), e.subscription_id is null,
                            e.voids_entry_id is null, e.order_ref is null), ',')
     from public.credit_ledger e where e.membership_id = pg_temp.ck('m20@D') and e.entry_type <> 'opening_balance'),
  'type=debit qty=-1 visit=t user=t center=t sub_null=t void_null=t ref_null=t',
  'AC-1 exactly one new ledger row: debit −1 referencing the visit, same membership/user/center');
select is(
  (select count(*)::int from public.credit_ledger_notes n
     join public.credit_ledger e on e.id = n.entry_id
    where e.membership_id = pg_temp.ck('m20@D') and e.entry_type = 'debit'),
  0, 'AC-1 no credit_ledger_notes row for the debit (member-initiated; notes are admin context, D-36)');
select is(
  (select string_agg(format('actor=%s role=%s action=%s otype=%s oid=%s center=%s reason_null=%s',
                            a.actor_id = pg_temp.ck('u20'), a.actor_role, a.action, a.object_type,
                            a.object_id = pg_temp.ck_visit(pg_temp.ck('u20'), pg_temp.ck('D')), a.center_id = pg_temp.ck('D'),
                            a.reason is null), ',')
     from public.audit_events a where a.actor_id = pg_temp.ck('u20') and a.request_id = pg_temp.ck_k(100)),
  'actor=t role=self action=visit.checked_in otype=visit oid=t center=t reason_null=t',
  'AC-13 one audit row: actor = member, actor_role self, visit.checked_in, object = visit, center, request_id = key');
select is(
  (select a.after from public.audit_events a where a.actor_id = pg_temp.ck('u20') and a.request_id = pg_temp.ck_k(100)),
  jsonb_build_object('membership_id', pg_temp.ck('m20@D'),
                     'entry_id', (select e.id from public.credit_ledger e where e.membership_id = pg_temp.ck('m20@D') and e.entry_type = 'debit'),
                     'token_no', 1, 'service_day', (now() at time zone 'Pacific/Kiritimati')::date,
                     'tea_code', 'e2e-ck4-tulsi', 'temperature_code', 'e2e-ck4-hot', 'shake_code', 'e2e-ck4-cocoa',
                     'surprise', false, 'balance_after', 2),
  'AC-13 audit after exactly {membership_id, entry_id (the debit), token_no, service_day, tea_code, temperature_code, shake_code, surprise, balance_after}');
select ok(
  (select coalesce(a.before::text, '') || coalesce(a.after::text, '')
     from public.audit_events a where a.actor_id = pg_temp.ck('u20') and a.request_id = pg_temp.ck_k(100))
  !~ '(\+?9190000030|E2E Ck4|E2E Iso3|\$2[aby]\$)',
  'AC-13 audit before/after hold no phone, member or center name, menu label or hash (D-23)');
select is(
  (select string_agg(format('action=%s hash=%s resp=%s', k.action, k.request_hash = pg_temp.ck_h(100),
                            k.response = pg_temp.r26('ac1')), ',')
     from public.idempotency_keys k where k.actor_id = pg_temp.ck('u20') and k.key = pg_temp.ck_k(100)),
  'action=visit.check_in hash=t resp=t',
  'AC-3 idempotency row (actor, key): action visit.check_in, the request hash, response = the ok body');
select is(
  array[pg_temp.t26_int(pg_temp.r26('ac1')->>'balance'), pg_temp.ck_balance(pg_temp.ck('m20@D')),
        pg_temp.t26_mine(pg_temp.ck('u20'), pg_temp.ck('D')), pg_temp.t26_roster(pg_temp.ck('m20@D'))],
  array[2, 2, 2, 2],
  'AC-1/AC-2 balance: response = SUM(ledger) = my_memberships (as the member) = member_roster = 3 − 1');
select pg_temp.ck_check('AC-1 the visit is complete: set constraints visits_complete immediate passes (I-3)');
-- labels are snapshots: renaming the menu items afterwards changes no order
do $$
begin
  update public.menu_items set label = 'E2E Ck4 Renamed ' || kind where center_id = pg_temp.ck('D');
end $$;
select is(
  (select string_agg(format('%s:%s:%s', o.kind, o.item_label, coalesce(o.temperature_label, '-')), ',' order by o.kind)
     from public.orders o where o.user_id = pg_temp.ck('u20')),
  'tea:E2E Ck4 Tulsi:E2E Ck4 Hot,shake:E2E Ck4 Cocoa:-',
  'AC-1 order labels are snapshots: renaming D''s menu items afterwards changes no order row');
select is(pg_temp.t26_myvisit(pg_temp.ck('u20'), pg_temp.ck('D')),
  'E2E Ck4 Tulsi|E2E Ck4 Hot|E2E Ck4 Cocoa|queued|locked|1|active|f',
  'AC-1/AC-15 my_visits (as the member): token 1, active, tea queued, shake locked, the snapshotted labels');

-- AC-2 credit accuracy: P1 / P2 / P3 (9) --------------------------------------------------------------------------
insert into pg_temp.t26_r values ('p1a', pg_temp.ck_run(pg_temp.ck_ci('u21', 200, 'A', 'tea', 'hot', 'shake')));
insert into pg_temp.t26_r values ('p1b', pg_temp.ck_run(pg_temp.ck_ci('u21', 201, 'B', 'tea', 'hot', 'shake')));
insert into pg_temp.t26_r values ('p2a', pg_temp.ck_run(pg_temp.ck_ci('u22', 202, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.okd('p1a'), pg_temp.okb(2), 'AC-2 P1 at A (3): accepted, balance 2, one visit/2 orders/1 debit/1 audit/1 key');
select is(pg_temp.okd('p1b'), pg_temp.okb(2), 'AC-2 P1 at B (3): accepted, balance 2 (A''s check-in did not touch B)');
select is(pg_temp.okd('p2a'), pg_temp.okb(0), 'AC-2 P2 at A (1): accepted, balance 0');
select pg_temp.ck_check('AC-2 P1 ×2, P2: visits complete (set constraints immediate passes)');
insert into pg_temp.t26_r values ('p2x', pg_temp.ck_run(pg_temp.ck_ci('u22', 203, 'A', 'tea', 'hot', 'shake')));
insert into pg_temp.t26_r values ('p3',  pg_temp.ck_run(pg_temp.ck_ci('u23', 204, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.j26('p2x'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'active_visit_exists',
                                'visitId', pg_temp.ck_visit(pg_temp.ck('u22'), pg_temp.ck('A')),
                                'tokenNo', (select v.token_no from public.visits v where v.id = pg_temp.ck_visit(pg_temp.ck('u22'), pg_temp.ck('A'))),
                                'centerName', 'E2E Iso3 A'),
             pg_temp.ck_idem_only()),
  'AC-2 P2 again (new key, balance 0, visit active): active_visit_exists {visitId, tokenNo, centerName}, only the key row written');
select is(pg_temp.j26('p3'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'no_credits', 'centerName', 'E2E Iso3 A', 'balance', 0), pg_temp.ck_idem_only()),
  'AC-2 P3 (membership, no credit): no_credits {centerName, balance 0}, only the key row written');
select is(
  array(select format('%s %s %s %s', x.l, pg_temp.ck_balance(pg_temp.ck(x.l)),
                      pg_temp.t26_mine(pg_temp.ck(x.u), pg_temp.ck(x.c)), pg_temp.t26_roster(pg_temp.ck(x.l)))
          from (values (1, 'm21@A', 'u21', 'A'), (2, 'm21@B', 'u21', 'B'), (3, 'm22@A', 'u22', 'A'), (4, 'm23@A', 'u23', 'A'))
               as x(i, l, u, c) order by x.i),
  array['m21@A 2 2 2', 'm21@B 2 2 2', 'm22@A 0 0 0', 'm23@A 0 0 0'],
  'AC-2 SUM(ledger) = my_memberships = member_roster: P1 2 at A, 2 at B; P2 0; P3 0 (unchanged by its refusal)');
select is(
  (select string_agg(format('%s:%s:%s', c.slug,
                            (select count(*) from public.visits v where v.center_id = c.id and v.user_id in (pg_temp.ck('u21'), pg_temp.ck('u22'), pg_temp.ck('u23'))),
                            (select count(*) from public.credit_ledger e where e.center_id = c.id and e.entry_type = 'debit'
                                and e.user_id in (pg_temp.ck('u21'), pg_temp.ck('u22'), pg_temp.ck('u23')))),
                     ',' order by c.slug)
     from public.centers c where c.id in (pg_temp.ck('A'), pg_temp.ck('B'))),
  'e2e-iso3-a:2:2,e2e-iso3-b:1:1',
  'AC-2 reconciliation (P1–P3) per center: count(debit) = count(visits) (A 2/2, B 1/1)');
select is(
  (select format('visits=%s bad=%s', count(*),
                 count(*) filter (where (select count(*) from public.credit_ledger e
                                          where e.visit_id = v.id and e.entry_type = 'debit' and e.quantity = -1
                                            and e.membership_id = v.membership_id) <> 1))
     from public.visits v where v.user_id in (pg_temp.ck('u21'), pg_temp.ck('u22'), pg_temp.ck('u23'))),
  'visits=3 bad=0',
  'AC-2 reconciliation (P1–P3): every visit has exactly one −1 debit at its own membership');

-- AC-3 idempotent (16) --------------------------------------------------------------------------------------------
insert into pg_temp.t26_r values ('i300a', pg_temp.ck_run(pg_temp.ck_ci('u24', 300, 'A', 'tea', 'hot', 'shake', false, 1500)));
select is(pg_temp.okd('i300a'), pg_temp.okb(2), 'AC-3 first call with key 300: accepted, balance 2');
select pg_temp.ck_check('AC-3 first call: visit complete');
insert into pg_temp.t26_r values ('i300b', pg_temp.ck_run(pg_temp.ck_ci('u24', 300, 'A', 'tea', 'hot', 'shake', false, 1500)));
insert into pg_temp.t26_r values ('i300c', pg_temp.ck_run(pg_temp.ck_ci('u24', 300, 'A', 'tea', 'hot', 'shake', false, 1500)));
insert into pg_temp.t26_r values ('i300d', pg_temp.ck_run(pg_temp.ck_ci('u24', 300, 'A', 'tea', 'hot', 'shake', false, 1500)));
insert into pg_temp.t26_r values ('i300e', pg_temp.ck_run(pg_temp.ck_ci('u24', 300, 'A', 'tea', 'hot', 'shake', false, 1500)));
select is(array[pg_temp.j26('i300b'), pg_temp.j26('i300c'), pg_temp.j26('i300d'), pg_temp.j26('i300e')],
  array_fill(pg_temp.rd(pg_temp.first26('i300a'), pg_temp.ck_zero()), array[4]),
  'AC-3 same key + same hash ×4 more (sequential): the identical body (same tokenNo, balance), nothing written');
insert into pg_temp.t26_r values ('i300f', pg_temp.ck_run(pg_temp.ck_ci('u24', 300, 'A', 'tea', 'hot', 'shake', false, 99999)));
select is(pg_temp.j26('i300f'), pg_temp.rd(pg_temp.first26('i300a'), pg_temp.ck_zero()),
  'AC-3 replay with another p_scan_to_submit_ms (same key + hash: the hash excludes it): identical body, nothing written');
select is(
  (select string_agg(format('n=1 ms=%s', v.scan_to_submit_ms), ',') from public.visits v where v.user_id = pg_temp.ck('u24')),
  'n=1 ms=1500', 'AC-3 the replay did not change the stored visit (one visit, scan_to_submit_ms still 1500)');
insert into pg_temp.t26_r values ('i300g', pg_temp.ck_run(pg_temp.ck_ci('u24', 300, 'A', 'tea2', 'hot', 'shake', false, 1500, 301)));
select is(pg_temp.j26('i300g'), pg_temp.rd(pg_temp.ck_err('idempotency_conflict'), pg_temp.ck_zero()),
  'AC-3 same key + another request hash (other selection): idempotency_conflict, nothing written');
select is(
  format('visits=%s orders=%s debits=%s audit=%s keys=%s',
         (select count(*) from public.visits v where v.user_id = pg_temp.ck('u24')),
         (select count(*) from public.orders o where o.user_id = pg_temp.ck('u24')),
         (select count(*) from public.credit_ledger e where e.user_id = pg_temp.ck('u24') and e.entry_type = 'debit'),
         (select count(*) from public.audit_events a where a.actor_id = pg_temp.ck('u24')),
         (select count(*) from public.idempotency_keys k where k.actor_id = pg_temp.ck('u24'))),
  'visits=1 orders=2 debits=1 audit=1 keys=1',
  'AC-3 after 7 calls with key 300: 1 visit, 2 orders, 1 debit, 1 audit row, 1 idempotency row');
insert into pg_temp.t26_r values ('i300h', pg_temp.ck_run(pg_temp.ck_ci('u26', 300, 'A', 'tea', 'hot', 'shake', false, 1500)));
select is(
  jsonb_build_object('ok', pg_temp.r26('i300h')->'ok', 'd', pg_temp.j26('i300h')->'d',
                     'own_visit', pg_temp.t26_uuid(pg_temp.r26('i300h')->>'visitId') = pg_temp.ck_visit(pg_temp.ck('u26'), pg_temp.ck('A'))),
  jsonb_build_object('ok', true, 'd', pg_temp.ck_accept(), 'own_visit', true),
  'AC-3 the same key used by another member: keys are per actor, an independent accepted visit of that member');
select pg_temp.ck_check('AC-3 other actor: visit complete');
insert into pg_temp.t26_r values ('i310a', pg_temp.ck_run(pg_temp.ck_ci('u25', 310, 'A', null, 'hot', 'shake', true)));
select is(
  jsonb_build_object('ok', pg_temp.r26('i310a')->'ok', 'd', pg_temp.j26('i310a')->'d', 'surprise', pg_temp.r26('i310a')->'tea'->'surprise',
                     'active_flavor', pg_temp.t26_uuid(pg_temp.r26('i310a')->'tea'->>'flavorId') in (pg_temp.ck('A:tea'), pg_temp.ck('A:tea2'))),
  jsonb_build_object('ok', true, 'd', pg_temp.ck_accept(), 'surprise', true, 'active_flavor', true),
  'AC-7 Surprise me at A: accepted, tea.surprise true, tea.flavorId one of A''s active flavors');
insert into pg_temp.t26_r values ('i310b', pg_temp.ck_run(pg_temp.ck_ci('u25', 310, 'A', null, 'hot', 'shake', true)));
insert into pg_temp.t26_r values ('i310c', pg_temp.ck_run(pg_temp.ck_ci('u25', 310, 'A', null, 'hot', 'shake', true)));
select is(array[pg_temp.j26('i310b'), pg_temp.j26('i310c')],
  array_fill(pg_temp.rd(pg_temp.first26('i310a'), pg_temp.ck_zero()), array[2]),
  'AC-3/AC-7 Surprise replays: identical body (same chosen flavor, same token), nothing written');
select pg_temp.ck_check('AC-7 Surprise: visit complete');
-- a stored refusal is replayed for its key even after the state changed (A-11)
insert into pg_temp.t26_r values ('i320a', pg_temp.ck_run(pg_temp.ck_ci('u29', 320, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.j26('i320a'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'membership_paused', 'centerName', 'E2E Iso3 A'), pg_temp.ck_idem_only()),
  'AC-5 order: paused + balance 0 → membership_paused {centerName} (before no_credits), stored (key row only)');
do $$
begin
  update public.center_memberships set status = 'active', status_changed_at = now() where id = pg_temp.ck('m29@A');
  insert into public.credit_ledger (membership_id, user_id, center_id, entry_type, quantity)
  values (pg_temp.ck('m29@A'), pg_temp.ck('u29'), pg_temp.ck('A'), 'opening_balance', 2);
end $$;
insert into pg_temp.t26_r values ('i320b', pg_temp.ck_run(pg_temp.ck_ci('u29', 320, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.j26('i320b'), pg_temp.rd(pg_temp.first26('i320a'), pg_temp.ck_zero()),
  'AC-3 the same key after resume + credit: the stored membership_paused is replayed, nothing written');
insert into pg_temp.t26_r values ('i321', pg_temp.ck_run(pg_temp.ck_ci('u29', 321, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.okd('i321'), pg_temp.okb(1), 'AC-3 a new key after resume + credit: accepted, balance 1');
select pg_temp.ck_check('AC-3 resumed member: visit complete');

-- AC-4 one active visit per member per center (6) -----------------------------------------------------------------
insert into pg_temp.t26_r values ('v400', pg_temp.ck_run(pg_temp.ck_ci('u27', 400, 'B', 'tea', 'hot', 'shake')));
insert into pg_temp.t26_r values ('v401', pg_temp.ck_run(pg_temp.ck_ci('u27', 401, 'A', 'tea', 'hot', 'shake')));
select is(array[pg_temp.okd('v400'), pg_temp.okd('v401')], array[pg_temp.okb(2), pg_temp.okb(2)],
  'AC-4 an active visit at B does not block A: both accepted, each at its own wallet (2, 2)');
select pg_temp.ck_check('AC-4 B and A: visits complete');
insert into pg_temp.t26_r values ('v402', pg_temp.ck_run(pg_temp.ck_ci('u27', 402, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.j26('v402'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'active_visit_exists',
                                'visitId', pg_temp.ck_visit(pg_temp.ck('u27'), pg_temp.ck('A')),
                                'tokenNo', (select v.token_no from public.visits v where v.id = pg_temp.ck_visit(pg_temp.ck('u27'), pg_temp.ck('A'))),
                                'centerName', 'E2E Iso3 A'),
             pg_temp.ck_idem_only()),
  'AC-4 new key with an active visit at A: active_visit_exists with A''s visit and token (not B''s), only the key row written');
insert into pg_temp.t26_r values ('v403', pg_temp.ck_run(pg_temp.ck_ci('u27', 402, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.j26('v403'), pg_temp.rd(pg_temp.first26('v402'), pg_temp.ck_zero()),
  'AC-4 that key again: the stored active_visit_exists is replayed, nothing written');
select is(array[pg_temp.ck_balance(pg_temp.ck('m27@A')), pg_temp.ck_balance(pg_temp.ck('m27@B'))], array[2, 2],
  'AC-4 balances unchanged by the refusal (A 2, B 2)');
insert into pg_temp.t26_r values ('v404', pg_temp.ck_run(pg_temp.ck_ci('u27', 404, 'A', 'tea', 'hot', 'shakeoff')));
select is(pg_temp.j26('v404')->'r'->>'code', 'active_visit_exists',
  'AC-5 order: active visit + unavailable item → active_visit_exists (checked before the menu)');

-- AC-5 refusals, one case per code, exact body and deltas (43) ----------------------------------------------------
-- step 0: invalid_request (not stored)
insert into pg_temp.t26_r values
  ('n500', pg_temp.ck_run(pg_temp.ck_q(null, pg_temp.ck_k(500), pg_temp.ck_h(500), 'e2e-iso3-a', pg_temp.ck('A:tea'), false, pg_temp.ck('A:hot'), pg_temp.ck('A:shake'), 1000))),
  ('n501', pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('M'), null, pg_temp.ck_h(501), 'e2e-iso3-a', pg_temp.ck('A:tea'), false, pg_temp.ck('A:hot'), pg_temp.ck('A:shake'), 1000))),
  ('n502', pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('M'), pg_temp.ck_k(502), null, 'e2e-iso3-a', pg_temp.ck('A:tea'), false, pg_temp.ck('A:hot'), pg_temp.ck('A:shake'), 1000))),
  ('n503', pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('M'), pg_temp.ck_k(503), upper(pg_temp.ck_h(503)), 'e2e-iso3-a', pg_temp.ck('A:tea'), false, pg_temp.ck('A:hot'), pg_temp.ck('A:shake'), 1000))),
  ('n504', pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('M'), pg_temp.ck_k(504), left(pg_temp.ck_h(504), 63), 'e2e-iso3-a', pg_temp.ck('A:tea'), false, pg_temp.ck('A:hot'), pg_temp.ck('A:shake'), 1000))),
  ('n505', pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('M'), pg_temp.ck_k(505), repeat('g', 64), 'e2e-iso3-a', pg_temp.ck('A:tea'), false, pg_temp.ck('A:hot'), pg_temp.ck('A:shake'), 1000)));
select is(pg_temp.j26(x.n), pg_temp.rd(pg_temp.ck_err('invalid_request'), pg_temp.ck_zero()),
          format('AC-5 step 0: %s → invalid_request, nothing written (not stored)', x.d))
  from (values (1, 'n500', 'null p_actor'), (2, 'n501', 'null p_request_id'), (3, 'n502', 'null p_request_hash'),
               (4, 'n503', 'uppercase hex hash'), (5, 'n504', '63-char hash'), (6, 'n505', 'non-hex 64-char hash'))
       as x(i, n, d) order by x.i;
-- step 3: center_not_found (not stored); M has a valid A selection in every case
insert into pg_temp.t26_r
select 'f' || x.i, pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('M'), pg_temp.ck_k(510 + x.i), pg_temp.ck_h(510 + x.i), x.s,
                                                pg_temp.ck('A:tea'), false, pg_temp.ck('A:hot'), pg_temp.ck('A:shake'), 1000))
  from (values (1, null::text), (2, 'BAD_slug'), (3, 'ab'), (4, repeat('a', 41)), (5, '-ab'), (6, 'a--b'), (7, 'admin'),
               (8, 'e2e-ck4-unknown'), (9, 'E2E-ISO3-A'), (10, 'e2e-iso3-a ')) as x(i, s)
 order by x.i;
select is(pg_temp.j26('f' || x.i), pg_temp.rd(pg_temp.ck_err('center_not_found'), pg_temp.ck_zero()),
          format('AC-5 step 3: slug %s → center_not_found, nothing written (not stored)', x.d))
  from (values (1, 'null'), (2, '"BAD_slug" (format)'), (3, '"ab" (< 3 chars)'), (4, '41 chars'), (5, '"-ab"'),
               (6, '"a--b"'), (7, '"admin" (reserved)'), (8, '"e2e-ck4-unknown" (valid format, no center)'),
               (9, '"E2E-ISO3-A" (uppercase of a real slug)'), (10, '"e2e-iso3-a " (trailing space)')) as x(i, d)
 order by x.i;
-- step 3: center_inactive (not stored), incl. a platform admin's own membership there (D-40)
insert into pg_temp.t26_r values
  ('c520', pg_temp.ck_run(pg_temp.ck_ci('MC', 520, 'C', 'tea', 'hot', 'shake'))),
  ('c521', pg_temp.ck_run(pg_temp.ck_ci('PA', 521, 'C', 'tea', 'hot', 'shake')));
select is(pg_temp.j26('c520'), pg_temp.rd(pg_temp.ck_err('center_inactive'), pg_temp.ck_zero()),
  'AC-5 member at inactive C (balance 11) → center_inactive, nothing written (step 3: not stored)');
select is(pg_temp.j26('c521'), pg_temp.rd(pg_temp.ck_err('center_inactive'), pg_temp.ck_zero()),
  'AC-5 platform admin''s own membership at inactive C (D-40) → center_inactive, nothing written');
-- step 3: not_member + centerName (not stored)
insert into pg_temp.t26_r values
  ('m530', pg_temp.ck_run(pg_temp.ck_ci('S', 530, 'A', 'tea', 'hot', 'shake'))),
  ('m531', pg_temp.ck_run(pg_temp.ck_ci('M', 531, 'B', 'tea', 'hot', 'shake')));
select is(pg_temp.j26('m530'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'not_member', 'centerName', 'E2E Iso3 A'), pg_temp.ck_zero()),
  'AC-5 staff at A without a membership → not_member {centerName}, nothing written (a role is not a membership)');
select is(pg_temp.j26('m531'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'not_member', 'centerName', 'E2E Iso3 B'), pg_temp.ck_zero()),
  'AC-5 member of A only at B → not_member {centerName: B}, nothing written');
-- step 5: membership_paused / no_credits (stored); step 2: pin_change_required (not stored)
insert into pg_temp.t26_r values
  ('p540', pg_temp.ck_run(pg_temp.ck_ci('M2', 540, 'A', 'tea', 'hot', 'shake'))),
  ('z541', pg_temp.ck_run(pg_temp.ck_ci('MAB', 541, 'A', 'tea', 'hot', 'shake'))),
  ('t542', pg_temp.ck_run(pg_temp.ck_ci('T', 542, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.j26('p540'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'membership_paused', 'centerName', 'E2E Iso3 A'), pg_temp.ck_idem_only()),
  'AC-5 paused membership (balance 3, D-17) → membership_paused {centerName}, only the key row written (stored)');
select is(pg_temp.j26('z541'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'no_credits', 'centerName', 'E2E Iso3 A', 'balance', 0), pg_temp.ck_idem_only()),
  'AC-5 balance 0 → no_credits {centerName, balance 0}, only the key row written (stored)');
select is(pg_temp.j26('t542'), pg_temp.rd(pg_temp.ck_err('pin_change_required'), pg_temp.ck_zero()),
  'AC-12 PIN change pending (balance 1) → pin_change_required, nothing written (step 2: not stored)');
-- step 3: shake_required / invalid_order (not stored)
insert into pg_temp.t26_r values
  ('o550', pg_temp.ck_run(pg_temp.ck_ci('M', 550, 'A', 'tea', 'hot', null))),
  ('o551', pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('M'), pg_temp.ck_k(551), pg_temp.ck_h(551), 'e2e-iso3-a', pg_temp.ck('A:tea'), null, pg_temp.ck('A:hot'), pg_temp.ck('A:shake'), 1000))),
  ('o552', pg_temp.ck_run(pg_temp.ck_ci('M', 552, 'A', 'tea', null, 'shake'))),
  ('o553', pg_temp.ck_run(pg_temp.ck_ci('M', 553, 'A', 'tea', 'hot', 'shake', true))),
  ('o554', pg_temp.ck_run(pg_temp.ck_ci('M', 554, 'A', null, 'hot', 'shake', false)));
select is(pg_temp.j26('o550'), pg_temp.rd(pg_temp.ck_err('shake_required'), pg_temp.ck_zero()),
  'AC-6 no shake (tea-only) → shake_required, nothing written (not stored)');
select is(pg_temp.j26(x.n), pg_temp.rd(pg_temp.ck_err('invalid_order'), pg_temp.ck_zero()),
          format('AC-6 %s → invalid_order, nothing written (not stored)', x.d))
  from (values (1, 'o551', 'surprise null'), (2, 'o552', 'no temperature'),
               (3, 'o553', 'a flavor and surprise true'), (4, 'o554', 'no flavor and surprise false'))
       as x(i, n, d) order by x.i;
-- check-order matrix
insert into pg_temp.t26_r values
  ('x560', pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('T'), pg_temp.ck_k(560), pg_temp.ck_h(560), 'e2e-ck4-unknown', null, null, null, null, null))),
  ('x561', pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('T'), pg_temp.ck_k(561), null, 'e2e-iso3-a', pg_temp.ck('A:tea'), false, pg_temp.ck('A:hot'), pg_temp.ck('A:shake'), 1000))),
  ('x562', pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('M'), pg_temp.ck_k(562), pg_temp.ck_h(562), 'e2e-ck4-unknown', null, null, null, null, null))),
  ('x563', pg_temp.ck_run(pg_temp.ck_ci('MC', 563, 'C', null, null, null, null))),
  ('x564', pg_temp.ck_run(pg_temp.ck_ci('S', 564, 'A', null, null, null, null))),
  ('x565', pg_temp.ck_run(pg_temp.ck_ci('M', 565, 'A', null, null, null, null))),
  ('x566', pg_temp.ck_run(pg_temp.ck_ci('M2', 566, 'A', 'tea', 'hot', null))),
  ('x567', pg_temp.ck_run(pg_temp.ck_ci('M2', 567, 'A', 'tea', 'hot', 'shake', true))),
  ('x568', pg_temp.ck_run(pg_temp.ck_ci('MAB', 568, 'A', 'tea', null, 'shake'))),
  ('x569', pg_temp.ck_run(pg_temp.ck_ci('u28', 569, 'C', 'tea', 'hot', 'shake')));
select is(pg_temp.j26(x.n), pg_temp.rd(x.r, pg_temp.ck_zero()), format('AC-5 order: %s, nothing written', x.d))
  from (values
    (1, 'x560', pg_temp.ck_err('pin_change_required'), 'PIN pending + unknown slug + empty order → pin_change_required (step 2 before 3)'),
    (2, 'x561', pg_temp.ck_err('invalid_request'), 'PIN pending + null hash → invalid_request (step 0 first)'),
    (3, 'x562', pg_temp.ck_err('center_not_found'), 'unknown slug + empty order → center_not_found (before shake_required)'),
    (4, 'x563', pg_temp.ck_err('center_inactive'), 'inactive center + empty order → center_inactive (before shake_required)'),
    (5, 'x564', jsonb_build_object('ok', false, 'code', 'not_member', 'centerName', 'E2E Iso3 A'),
        'not a member + empty order → not_member (before shake_required)'),
    (6, 'x565', pg_temp.ck_err('shake_required'), 'no shake + surprise null + no temperature → shake_required (before invalid_order)'),
    (7, 'x566', pg_temp.ck_err('shake_required'), 'paused + no shake → shake_required (step 3 before the paused check of step 5; not stored)'),
    (8, 'x567', pg_temp.ck_err('invalid_order'), 'paused + flavor and surprise → invalid_order (step 3 before step 5)'),
    (9, 'x568', pg_temp.ck_err('invalid_order'), 'balance 0 + no temperature → invalid_order (step 3 before no_credits)'),
    (10, 'x569', pg_temp.ck_err('center_inactive'), 'inactive center + paused membership → center_inactive')
  ) as x(i, n, r, d) order by x.i;
-- paused + active visit → membership_paused; paused + unavailable item → membership_paused; 0 + unavailable item → no_credits
insert into pg_temp.t26_r values ('y570', pg_temp.ck_run(pg_temp.ck_ci('u30', 570, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.okd('y570'), pg_temp.okb(2), 'AC-5 order setup: member at A checks in (accepted, balance 2)');
select pg_temp.ck_check('AC-5 order setup: visit complete');
do $$
begin
  update public.center_memberships set status = 'paused', status_changed_at = now() where id = pg_temp.ck('m30@A');
end $$;
insert into pg_temp.t26_r values
  ('y571', pg_temp.ck_run(pg_temp.ck_ci('u30', 571, 'A', 'tea', 'hot', 'shake'))),
  ('y572', pg_temp.ck_run(pg_temp.ck_ci('M2', 572, 'A', 'teaoff', 'hot', 'shake'))),
  ('y573', pg_temp.ck_run(pg_temp.ck_ci('MAB', 573, 'A', 'teaoff', 'hot', 'shake')));
select is(pg_temp.j26('y571'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'membership_paused', 'centerName', 'E2E Iso3 A'), pg_temp.ck_idem_only()),
  'AC-5 order: paused + active visit → membership_paused (before active_visit_exists), stored');
select is(pg_temp.j26('y572'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'membership_paused', 'centerName', 'E2E Iso3 A'), pg_temp.ck_idem_only()),
  'AC-5 order: paused + unavailable item → membership_paused (before menu_item_unavailable), stored');
select is(pg_temp.j26('y573'),
  pg_temp.rd(jsonb_build_object('ok', false, 'code', 'no_credits', 'centerName', 'E2E Iso3 A', 'balance', 0), pg_temp.ck_idem_only()),
  'AC-5 order: balance 0 + unavailable item → no_credits (before menu_item_unavailable), stored');
select is(
  format('visits=%s M@A=%s M2@A=%s MAB@A=%s MAB@B=%s T@A=%s MC@C=%s PA@C=%s',
         (select count(*) from public.visits v
           where v.user_id in (pg_temp.ck('M'), pg_temp.ck('MAB'), pg_temp.ck('M2'), pg_temp.ck('S'), pg_temp.ck('T'),
                               pg_temp.ck('MC'), pg_temp.ck('CB'), pg_temp.ck('u23'), pg_temp.ck('u28'))
              or (v.user_id = pg_temp.ck('PA') and v.center_id = pg_temp.ck('C'))),
         pg_temp.ck_balance(pg_temp.ck('m:M@A')), pg_temp.ck_balance(pg_temp.ck('m:M2@A')),
         pg_temp.ck_balance(pg_temp.ck('m:MAB@A')), pg_temp.ck_balance(pg_temp.ck('m:MAB@B')),
         pg_temp.ck_balance(pg_temp.ck('m:T@A')), pg_temp.ck_balance(pg_temp.ck('m:MC@C')),
         pg_temp.ck_balance(pg_temp.ck('m:PA@C'))),
  'visits=0 M@A=15 M2@A=3 MAB@A=0 MAB@B=5 T@A=1 MC@C=11 PA@C=2',
  'AC-5 after every refusal: no visit for the refused callers, every refused wallet unchanged');

-- AC-6 menu_item_unavailable (stored) (15) ------------------------------------------------------------------------
insert into pg_temp.t26_r
select 'u' || x.i, pg_temp.ck_run(pg_temp.ck_ci('u31', 600 + x.i, 'A', x.t, x.h, x.s))
  from (values (1, 'teaoff', 'hot', 'shake'), (2, 'B:tea', 'hot', 'shake'), (3, 'shake', 'hot', 'shake'),
               (4, 'hot', 'hot', 'shake'), (5, 'tea', 'tea2', 'shake'), (6, 'tea', 'hotoff', 'shake'),
               (7, 'tea', 'B:hot', 'shake'), (8, 'tea', 'hot', 'shakeoff'), (9, 'tea', 'hot', 'B:shake'),
               (10, 'tea', 'hot', 'tea'), (11, 'tea', 'hot', 'UNKNOWN'), (12, 'UNKNOWN', 'hot', 'shake'))
       as x(i, t, h, s)
 order by x.i;
select is(pg_temp.j26('u' || x.i), pg_temp.rd(pg_temp.ck_err('menu_item_unavailable'), pg_temp.ck_idem_only()),
          format('AC-6 %s → menu_item_unavailable, only the key row written (stored)', x.d))
  from (values (1, 'inactive tea flavor'), (2, 'tea flavor of another center (B)'), (3, 'a shake as the tea flavor'),
               (4, 'a temperature as the tea flavor'), (5, 'a tea flavor as the temperature'), (6, 'inactive temperature'),
               (7, 'temperature of another center (B)'), (8, 'inactive shake'), (9, 'shake of another center (B)'),
               (10, 'a tea flavor as the shake'), (11, 'unknown shake id'), (12, 'unknown tea flavor id')) as x(i, d)
 order by x.i;
select is(
  format('balance=%s visits=%s keys=%s', pg_temp.ck_balance(pg_temp.ck('m31@A')),
         (select count(*) from public.visits v where v.user_id = pg_temp.ck('u31')),
         (select count(*) from public.idempotency_keys k where k.actor_id = pg_temp.ck('u31'))),
  'balance=3 visits=0 keys=12', 'AC-6 after 12 unavailable selections: balance 3, no visit, 12 stored keys');
insert into pg_temp.t26_r values ('u13', pg_temp.ck_run(pg_temp.ck_ci('u31', 613, 'A', 'tea2', 'hot', 'shake')));
select is(pg_temp.okd('u13'), pg_temp.okb(2), 'AC-6 the same member with an available selection: accepted, balance 2 (the refusals were the menu)');
select pg_temp.ck_check('AC-6 accepted after refusals: visit complete');

-- AC-7 Surprise me (8) --------------------------------------------------------------------------------------------
insert into pg_temp.t26_r values ('s700', pg_temp.ck_run(pg_temp.ck_ci('u32', 700, 'E', null, 'hot', 'shake', true)));
select is(
  jsonb_build_object('ok', pg_temp.r26('s700')->'ok', 'flavorId', pg_temp.r26('s700')->'tea'->'flavorId',
                     'label', pg_temp.r26('s700')->'tea'->'label', 'surprise', pg_temp.r26('s700')->'tea'->'surprise',
                     'd', pg_temp.j26('s700')->'d'),
  jsonb_build_object('ok', true, 'flavorId', pg_temp.ck('E:tea'), 'label', 'E2E Ck4 Mint E', 'surprise', true, 'd', pg_temp.ck_accept()),
  'AC-7 Surprise me at E (one active flavor, one inactive): the active flavor is chosen and returned (id, label, surprise true)');
select is(
  (select string_agg(format('item=%s code=%s label=%s surprise=%s', o.item_id = pg_temp.ck('E:tea'), o.item_code, o.item_label, o.surprise), ',')
     from public.orders o where o.user_id = pg_temp.ck('u32') and o.kind = 'tea'),
  'item=t code=e2e-ck4-mint label=E2E Ck4 Mint E surprise=t',
  'AC-7 the tea order stores the chosen flavor (id, code, label) and surprise = true');
select is(
  (select format('%s|%s', a.after->>'tea_code', a.after->>'surprise') from public.audit_events a
    where a.actor_id = pg_temp.ck('u32') and a.request_id = pg_temp.ck_k(700)),
  'e2e-ck4-mint|true', 'AC-7/AC-13 audit tea_code = the chosen flavor''s code, surprise true');
select is(pg_temp.t26_myvisit(pg_temp.ck('u32'), pg_temp.ck('E')),
  'E2E Ck4 Mint E|E2E Ck4 Warm E|E2E Ck4 Vanilla E|queued|locked|1|active|t',
  'AC-7 my_visits shows the member the chosen flavor and surprise = true');
select pg_temp.ck_check('AC-7 E: visit complete');
insert into pg_temp.t26_r values ('s701', pg_temp.ck_run(pg_temp.ck_ci('u33', 701, 'F', null, 'hot', 'shake', true)));
select is(pg_temp.j26('s701'), pg_temp.rd(pg_temp.ck_err('menu_item_unavailable'), pg_temp.ck_idem_only()),
  'AC-7 Surprise me at F (no active flavor) → menu_item_unavailable, only the key row written');
insert into pg_temp.t26_r
select 's7' || x.n, pg_temp.ck_run(pg_temp.ck_ci('u' || x.n, 700 + x.n, 'A', null, 'hot', 'shake', true))
  from generate_series(34, 39) as x(n) order by x.n;
select is(
  (select format('accepted=%s in_active_set=%s surprise_rows=%s',
                 count(*) filter (where r.j->'r'->>'ok' = 'true' and r.j->'d' = pg_temp.ck_accept()),
                 count(*) filter (where pg_temp.t26_uuid(r.j->'r'->'tea'->>'flavorId') in (pg_temp.ck('A:tea'), pg_temp.ck('A:tea2'))),
                 (select count(*) from public.orders o
                   where o.kind = 'tea' and o.surprise and o.item_id in (pg_temp.ck('A:tea'), pg_temp.ck('A:tea2'))
                     and o.user_id in (select pg_temp.ck('u' || n) from generate_series(34, 39) n)))
     from pg_temp.t26_r r where r.name like 's73%'),
  'accepted=6 in_active_set=6 surprise_rows=6',
  'AC-7 six Surprise check-ins at A: every chosen flavor is an active tea flavor of A (never the inactive one or another center''s)');
select pg_temp.ck_check('AC-7 six Surprise visits complete');

-- AC-9 per-center wallets (3) -------------------------------------------------------------------------------------
insert into pg_temp.t26_r values ('w800', pg_temp.ck_run(pg_temp.ck_ci('u40', 800, 'A', 'tea', 'hot', 'shake')));
select is(pg_temp.okd('w800'), pg_temp.okb(2), 'AC-9 member with A 3 and B 2 checks in at A: accepted, balance 2');
select is(
  format('A=%s B=%s visits_at_B=%s ledger_rows_at_B=%s', pg_temp.ck_balance(pg_temp.ck('m40@A')), pg_temp.ck_balance(pg_temp.ck('m40@B')),
         (select count(*) from public.visits v where v.user_id = pg_temp.ck('u40') and v.center_id = pg_temp.ck('B')),
         (select count(*) from public.credit_ledger e where e.membership_id = pg_temp.ck('m40@B'))),
  'A=2 B=2 visits_at_B=0 ledger_rows_at_B=1',
  'AC-9 A 3 → 2, B stays 2; no visit and no ledger row at B');
select pg_temp.ck_check('AC-9 visit complete');

-- AC-16 scan_to_submit_ms stored / null, never a refusal (3) ------------------------------------------------------
insert into pg_temp.t26_r
select 'ms' || x.n, pg_temp.ck_run(pg_temp.ck_q(pg_temp.ck('u' || x.n), pg_temp.ck_k(900 + x.n), pg_temp.ck_h(900 + x.n), 'e2e-iso3-b',
                                                 pg_temp.ck('B:tea'), false, pg_temp.ck('B:hot'), pg_temp.ck('B:shake'), x.ms))
  from (values (41, 0), (42, 3600000), (43, -1), (44, 3600001), (45, null::int)) as x(n, ms) order by x.n;
select is(array(select pg_temp.okd('ms' || n) from generate_series(41, 45) n order by n),
  array_fill(pg_temp.okb(0), array[5]),
  'AC-16 p_scan_to_submit_ms 0, 3600000, −1, 3600001, null: all accepted (never a refusal)');
select is(array(select (select v.scan_to_submit_ms from public.visits v where v.user_id = pg_temp.ck('u' || n))
                  from generate_series(41, 45) n order by n),
  array[0, 3600000, null, null, null]::int[],
  'AC-16 visits.scan_to_submit_ms: 0 and 3600000 stored; −1, 3600001 and null stored as null');
select pg_temp.ck_check('AC-16 five visits complete');

-- O-9 staff / center admin / platform admin on their own membership (3) -------------------------------------------
insert into pg_temp.t26_r values
  ('o1000', pg_temp.ck_run(pg_temp.ck_ci('SM', 1000, 'A', 'tea', 'hot', 'shake'))),
  ('o1001', pg_temp.ck_run(pg_temp.ck_ci('CA', 1001, 'A', 'tea', 'hot', 'shake'))),
  ('o1002', pg_temp.ck_run(pg_temp.ck_ci('PA', 1002, 'A', 'tea', 'hot', 'shake')));
select is(array[pg_temp.okd('o1000'), pg_temp.okd('o1001'), pg_temp.okd('o1002')],
  array[pg_temp.okb(1), pg_temp.okb(1), pg_temp.okb(1)],
  'O-9 staff, center admin and platform admin checking in on their own membership at A: accepted (2 → 1 each)');
select is(
  (select string_agg(a.actor_role, ',' order by a.request_id) from public.audit_events a
    where a.action = 'visit.checked_in' and a.request_id in (pg_temp.ck_k(1000), pg_temp.ck_k(1001), pg_temp.ck_k(1002))),
  'self,self,self', 'O-9/AC-13 their audit rows say actor_role self (the member path, not a staff/admin action)');
select pg_temp.ck_check('O-9 three visits complete');

-- whole file: AC-13 audit and AC-2 reconciliation after the mixed sequence; fixture wallets (6) --------------------
select is(
  (select format('visits=%s audit=%s unmatched=%s',
                 (select count(*) from public.visits),
                 (select count(*) from public.audit_events a where a.action = 'visit.checked_in'),
                 (select count(*) from public.visits v
                   where (select count(*) from public.audit_events a
                           where a.action = 'visit.checked_in' and a.object_type = 'visit' and a.object_id = v.id
                             and a.actor_id = v.user_id and a.actor_role = 'self' and a.center_id = v.center_id
                             and a.request_id = v.request_id) <> 1
                      or not exists (select 1 from public.idempotency_keys k
                                      where k.actor_id = v.user_id and k.key = v.request_id and k.action = 'visit.check_in'
                                        and k.response->>'visitId' = v.id::text)))),
  'visits=28 audit=28 unmatched=0',
  'AC-13 whole file: 28 accepted visits, exactly one visit.checked_in row each (actor, self, center, request_id = the key whose stored response names the visit); refusals wrote none');
select is(
  (select string_agg(format('%s:%s:%s', c.slug,
                            (select count(*) from public.visits v where v.center_id = c.id),
                            (select count(*) from public.credit_ledger e where e.center_id = c.id and e.entry_type = 'debit')),
                     ',' order by c.slug)
     from public.centers c
    where exists (select 1 from public.visits v where v.center_id = c.id)
       or exists (select 1 from public.credit_ledger e where e.center_id = c.id and e.entry_type = 'debit')),
  'e2e-ck4-d:1:1,e2e-ck4-e:1:1,e2e-iso3-a:19:19,e2e-iso3-b:7:7',
  'AC-2 reconciliation per center after the mixed sequence (accepts, refusals, replays, 4 centers): count(debit) = count(visits)');
select is(
  format('debits_without_visit=%s visits_without_one_debit=%s',
         (select count(*) from public.credit_ledger e where e.entry_type = 'debit' and e.visit_id is null),
         (select count(*) from public.visits v
           where (select count(*) from public.credit_ledger e
                   where e.visit_id = v.id and e.entry_type = 'debit' and e.quantity = -1 and e.membership_id = v.membership_id) <> 1
              or (select count(*) from public.credit_ledger e where e.visit_id = v.id) <> 1)),
  'debits_without_visit=0 visits_without_one_debit=0',
  'AC-2 reconciliation: every debit has a visit_id; every visit exactly one ledger row, a −1 debit at its own membership');
select is(
  (select format('checked=%s mismatched=%s', count(*),
                 count(*) filter (where not (pg_temp.ck_balance(m.id) = pg_temp.t26_roster(m.id)
                                             and pg_temp.ck_balance(m.id) = pg_temp.t26_mine(m.user_id, m.center_id))))
     from public.center_memberships m
    where exists (select 1 from public.visits v where v.membership_id = m.id)),
  'checked=28 mismatched=0',
  'AC-2 every membership with a visit: SUM(ledger) = member_roster.balance = my_memberships.balance (as the member)');
select is(
  (select count(*)::int from public.center_memberships m where pg_temp.ck_balance(m.id) < 0), 0,
  'AC-2/AC-33 no membership balance below 0');
select is(pg_temp.ck_fixture_wallets(), (select w from pg_temp.t26_fixture),
  'fixture wallets 10/5/3 unchanged (seed-fixtures memberships of +91 90000 00001/00002: balance and visits as at file start)');

reset role;
select * from finish();
rollback;
