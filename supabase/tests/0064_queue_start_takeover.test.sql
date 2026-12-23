-- 11 start / step / takeover at function level (11-M2 20261224000002_queue_workflow Part 5; spec FR-3, FR-4, AC-6..AC-18;
-- plan.md A5 (this part), A6 (takeover part, appended by its own test: commit)).
-- Part 1 (A5): public.queue_start_order(p_actor uuid, p_request_id uuid, p_request_hash text, p_order_id uuid) returns
--   jsonb (idempotency action 'order.start') and public.queue_advance_order (same signature, new body):
--   (0) shape → invalid_request; (2) pin_change_required; (3) order read → not_found, centre not a staff/centre_admin
--   centre of the actor → forbidden (none stored); (4) claim; (5) stored in this order: center_inactive,
--   visit_not_active {visitStatus, endReason}, X preparing and owned by the actor → ok noop:true, X not queued →
--   state_changed {currentState, tokenNo, visitStatus}, the actor's open order → open_token_exists {tokenNo, kind,
--   orderId, centerId, centerName}, FIFO-first of the centre, kind and current service day ≠ X → not_next {tokenNo};
--   then X → preparing with owner = actor (unique_violation → open_token_exists); one order.advanced row (before
--   {state:'queued'}, after {state, kind, visit_id, token_no, owner_id, shake_unlocked:false, visit_completed:false});
--   ok {ok, noop:false, orderId, kind, state:'preparing', visitId, visitStatus, tokenNo, teaState, shakeState, ownerId}.
--   Step: preparing → ready and ready → served by the owner only (another person → not_owner {tokenNo}, stored), tea
--   served → completed by any staff/centre admin of the centre (even one holding an open token; shake unlocked),
--   expectedState queued → invalid_transition (not stored), shake served → invalid_transition (not stored); ownerId in
--   the response (open states only). Member tea_done from ready → state_changed {currentState ready} (AC-15).
--   AC-7: member and guest orders share one queue; another kind, another centre or an earlier service day never block.
--   AC-4: one open order per person across centres. AC-18: cancel (with or without refund) and the day close cancel
--   preparing/ready orders and free the owner; a cancelled ready shake of a member visit is refundable.
-- Calls run as service_role with service-role claims (pg_temp.call64, as queue-action), then every deferred check is
-- forced and deferred again (H-4). Any error, a missing function (42883) included, is returned as {"raised": …}: no
-- case aborts the file. Setup uses only 04/05/07-B writers that exist before A5 (member_check_in,
-- queue_create_guest_visit, queue_cancel_visit, member_complete_tea, private.day_close_visit).
-- Fixtures: test-utils/checkin_prelude_04.psql (helpers only). Fresh centres "E2E Q64 W/V/E" (e2e-q64-w/-v/-e) with
-- menus "E2E Q64 …"; personas +91 90000 030nn (ck_user 70–90, "E2E Ck4 Member nn"): staff/centre admins 70–77,
-- members 78–90 (own opening balances). In-transaction, rolled back; no fixture user, centre or wallet is touched.
-- Red before 11-A5 (CI db): the catalog line, every start line ({"raised":"42883", … queue_start_order … does not
-- exist}) and every line that depends on a started order (steps answer state_changed from queued, owner rows '-'), the
-- not_next / open_token_exists / not_owner lines, the step-queued line (10 answers ok), the AC-15 ready line, the
-- AC-18 owner-freed lines and the aggregates. Guards (ok before A5): the setup line, the invalid_request lines, the
-- pin / not_found / forbidden lines (the old function is never called) and the "nothing stored" guard.
-- Part 2 (A6): public.queue_take_over_order(p_actor, p_request_id, p_request_hash, p_order_id, p_expected_owner) returns
--   jsonb (idempotency action 'order.takeover'): (0) null expected owner / order → invalid_request; (2), (3) as start
--   (not stored); stored in this order: visit_not_active, X not preparing/ready → state_changed {currentState, tokenNo,
--   visitStatus}, owner = actor → ok noop:true (before the expected-owner check), owner ≠ expected → owner_changed
--   {tokenNo, currentState}, the actor's other open order → open_token_exists (after owner_changed); then owner → actor,
--   state and timestamps kept; one order.taken_over row (object_type order, actor role at the centre, reason null,
--   before {owner_id, state}, after {owner_id, state, kind, visit_id, token_no}); ok {ok, noop:false, orderId, kind,
--   state, visitId, tokenNo, ownerId}. AC-17 single session: the previous owner's step → not_owner; Ready first →
--   takeover on ready. AC-18: a cancel frees the taker. Reconciliation 8e shape on every order.taken_over row.
--   Red before 11-A6 (CI db): the catalog line and every takeover line ({"raised":"42883", … queue_take_over_order …
--   does not exist}) and the lines that depend on a takeover (rows, audit, not_owner, the V6 start that needs S2 freed,
--   aggregates). Guard (ok before A6): the 'nothing stored' line. No line aborts the file (call64 returns errors).
begin;
create extension if not exists pgtap with schema extensions;
select plan(80);

\ir test-utils/checkin_prelude_04.psql

-- centres, menus, personas ------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.ck_center('W', 'e2e-q64-w', 'E2E Q64 W', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('V', 'e2e-q64-v', 'E2E Q64 V', 'Asia/Kolkata', true);
  perform pg_temp.ck_center('E', 'e2e-q64-e', 'E2E Q64 E', 'Pacific/Pago_Pago', true);
end $$;
select pg_temp.ck_item(c, k, kind, 'e2e-q64-' || lower(c) || '-' || k, 'E2E Q64 ' || c || ' ' || k, true)
  from (values ('W'), ('V'), ('E')) as cc(c)
 cross join (values ('tea', 'tea_flavor'), ('hot', 'tea_temperature'), ('shake', 'shake')) as kk(k, kind);
select pg_temp.ck_user(n) from generate_series(70, 77) as g(n);
-- S1 70, S2 71, S3 73 (W and V) staff at W; CA 72 centre admin at W; SV 74 staff at V; SE 75, SE2 76 staff at E;
-- T 77 staff at W with a pending PIN change
insert into public.role_assignments (user_id, role, center_id)
select pg_temp.ck('u' || u), r::public.staff_role, pg_temp.ck(c)
  from (values (70, 'staff', 'W'), (71, 'staff', 'W'), (72, 'center_admin', 'W'), (73, 'staff', 'W'), (73, 'staff', 'V'),
               (74, 'staff', 'V'), (75, 'staff', 'E'), (76, 'staff', 'E'), (77, 'staff', 'W')) as x(u, r, c);
update public.auth_pins set must_change_pin = true where user_id = pg_temp.ck('u77');
-- members: 78 at W (no visit; no staff role), 80–83 at W, 84–85 at V, 88–90 at E (balance 3 each)
select pg_temp.ck_member(n, c, 3)
  from (values (78, 'W'), (80, 'W'), (81, 'W'), (82, 'W'), (83, 'W'), (84, 'V'), (85, 'V'), (88, 'E'), (89, 'E'), (90, 'E'))
       as x(n, c);

-- helpers -----------------------------------------------------------------------------------------------------------
-- one statement returning one jsonb, as service_role (claims set), then every deferred check forced and deferred again
-- as the owner; any error → {"raised": sqlstate, "message": …} with the call's effects rolled back (never an abort)
create function pg_temp.call64(p_sql text) returns jsonb language plpgsql as $$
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
  perform pg_temp.ck_owner();
  return r;
end $$;
-- raw start / step with explicit arguments (shape cases)
create function pg_temp.start64r(p_actor uuid, p_key uuid, p_hash text, p_order uuid) returns jsonb language sql as $$
  select pg_temp.call64(format('select public.queue_start_order(%L::uuid, %L::uuid, %L::text, %L::uuid)',
                               p_actor, p_key, p_hash, p_order)) $$;
-- by label: actor label, key/hash number, order label (expected state for a step)
create function pg_temp.st64(p_actor text, p_n int, p_order text) returns jsonb language sql as $$
  select pg_temp.start64r(pg_temp.ck(p_actor), pg_temp.ck_k(p_n), pg_temp.ck_h(p_n), pg_temp.ck(p_order)) $$;
create function pg_temp.sp64(p_actor text, p_n int, p_order text, p_expected text) returns jsonb language sql as $$
  select pg_temp.call64(format(
    'select public.queue_advance_order(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.order_state)',
    pg_temp.ck(p_actor), pg_temp.ck_k(p_n), pg_temp.ck_h(p_n), pg_temp.ck(p_order), p_expected)) $$;
create function pg_temp.done64(p_member text, p_n int, p_visit text) returns jsonb language sql as $$
  select pg_temp.call64(format('select public.member_complete_tea(%L::uuid, %L::uuid, %L::text, %L::uuid)',
                               pg_temp.ck(p_member), pg_temp.ck_k(p_n), pg_temp.ck_h(p_n), pg_temp.ck(p_visit))) $$;
create function pg_temp.cancel64(p_actor text, p_n int, p_visit text, p_refund boolean) returns jsonb language sql as $$
  select pg_temp.call64(format(
    'select public.queue_cancel_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, %L::boolean)',
    pg_temp.ck(p_actor), pg_temp.ck_k(p_n), pg_temp.ck_h(p_n), pg_temp.ck(p_visit), 'E2E q64 member left', p_refund)) $$;

-- check-in of member n at a centre (default selection); labels v:<label>, o:<label>:tea, o:<label>:shake
create function pg_temp.ci64(p_n int, p_key int, p_center text, p_label text) returns text language plpgsql as $$
declare r jsonb;
begin
  r := pg_temp.call64(pg_temp.ck_ci('u' || p_n, p_key, p_center, 'tea', 'hot', 'shake'));
  if coalesce((r ->> 'ok')::boolean, false) then
    insert into pg_temp.ck_fx (label, id) values
      ('v:' || p_label, (r ->> 'visitId')::uuid),
      ('o:' || p_label || ':tea', (r -> 'tea' ->> 'orderId')::uuid),
      ('o:' || p_label || ':shake', (r -> 'shake' ->> 'orderId')::uuid);
    return p_label || '=' || (r ->> 'tokenNo');
  end if;
  return p_label || '=' || r::text;
end $$;
-- guest visit created by a staff actor at a centre (07-B writer); same labels
create function pg_temp.gv64(p_actor text, p_key int, p_center text, p_label text) returns text language plpgsql as $$
declare r jsonb; v uuid;
begin
  r := pg_temp.call64(format(
    'select public.queue_create_guest_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid, false, %L::uuid, %L::uuid, null::uuid)',
    pg_temp.ck(p_actor), pg_temp.ck_k(p_key), pg_temp.ck_h(p_key), pg_temp.ck(p_center),
    pg_temp.ck(p_center || ':tea'), pg_temp.ck(p_center || ':hot'), pg_temp.ck(p_center || ':shake')));
  if coalesce((r ->> 'ok')::boolean, false) then
    v := (r ->> 'visitId')::uuid;
    insert into pg_temp.ck_fx (label, id)
    select 'v:' || p_label, v
    union all select 'o:' || p_label || ':' || o.kind::text, o.id from public.orders o where o.visit_id = v;
    return p_label || '=' || (r ->> 'tokenNo');
  end if;
  return p_label || '=' || r::text;
end $$;

create function pg_temp.lbl64(p uuid) returns text language sql stable as $$
  select coalesce((select f.label from pg_temp.ck_fx f where f.id = p order by f.label limit 1), '?') $$;
create function pg_temp.tsn64(p timestamptz) returns text language sql stable as $$
  select case when p is null then 'null' when p = now() then 'now' else 'old' end $$;
create function pg_temp.err64(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code) $$;
create function pg_temp.tok64(p_visit text) returns int language sql stable as $$
  select v.token_no from public.visits v where v.id = pg_temp.ck(p_visit) $$;
-- expected ok / noop of start and step (ids and token from the rows)
create function pg_temp.ok64(p_o text, p_noop boolean, p_state text, p_vs text, p_tea text, p_shake text, p_owner text)
returns jsonb language plpgsql as $$
declare r record;
begin
  perform pg_temp.ck_owner();
  select o.id, o.kind::text as kind, o.visit_id, v.token_no into r
    from public.orders o join public.visits v on v.id = o.visit_id where o.id = pg_temp.ck(p_o);
  return jsonb_build_object('ok', true, 'noop', p_noop, 'orderId', r.id, 'kind', r.kind, 'state', p_state,
                            'visitId', r.visit_id, 'visitStatus', p_vs, 'tokenNo', r.token_no, 'teaState', p_tea,
                            'shakeState', p_shake, 'ownerId', case when p_owner is null then null else pg_temp.ck(p_owner) end);
end $$;
create function pg_temp.sc64(p_visit text, p_current text, p_vs text) returns jsonb language sql stable as $$
  select jsonb_build_object('ok', false, 'code', 'state_changed', 'currentState', p_current,
                            'tokenNo', pg_temp.tok64(p_visit), 'visitStatus', p_vs) $$;
create function pg_temp.nn64(p_code text, p_visit text) returns jsonb language sql stable as $$
  select jsonb_build_object('ok', false, 'code', p_code, 'tokenNo', pg_temp.tok64(p_visit)) $$;
create function pg_temp.ote64(p_order text) returns jsonb language plpgsql as $$
declare r record;
begin
  perform pg_temp.ck_owner();
  select v.token_no, o.kind::text as kind, o.id, c.id as cid, c.name into r
    from public.orders o join public.visits v on v.id = o.visit_id join public.centers c on c.id = o.center_id
   where o.id = pg_temp.ck(p_order);
  return jsonb_build_object('ok', false, 'code', 'open_token_exists', 'tokenNo', r.token_no, 'kind', r.kind,
                            'orderId', r.id, 'centerId', r.cid, 'centerName', r.name);
end $$;
-- an order's state and owner: 'state|owner=<label|->|since=<tsn>|prep=<tsn>|ready=<tsn>'
create function pg_temp.own64(p_o text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select format('%s|owner=%s|since=%s|prep=%s|ready=%s', o.state,
                case when o.owner_id is null then '-' else pg_temp.lbl64(o.owner_id) end,
                pg_temp.tsn64(o.owner_since), pg_temp.tsn64(o.preparing_at), pg_temp.tsn64(o.ready_at))
    into v from public.orders o where o.id = pg_temp.ck(p_o);
  return coalesce(v, '<no order>');
end $$;
-- open (preparing/ready) orders held by a person, anywhere
create function pg_temp.open64(p_actor text) returns int language sql stable as $$
  select count(*)::int from public.orders o where o.owner_id = pg_temp.ck(p_actor) and o.state in ('preparing', 'ready') $$;
-- order.advanced rows of one order (count) and of one order + key (text)
create function pg_temp.na64(p_o text) returns int language sql stable as $$
  select count(*)::int from public.audit_events a where a.action = 'order.advanced' and a.object_id = pg_temp.ck(p_o) $$;
create function pg_temp.au64(p_o text, p_n int) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select format('n=%s actor=%s role=%s type=%s center=%s reason=%s before=%s after=%s', count(*),
                string_agg(pg_temp.lbl64(a.actor_id), ','), string_agg(a.actor_role, ','), string_agg(a.object_type, ','),
                string_agg(pg_temp.lbl64(a.center_id), ','), coalesce(string_agg(a.reason, ','), 'null'),
                string_agg(a.before::text, ','), string_agg(a.after::text, ','))
    into v from public.audit_events a
   where a.action = 'order.advanced' and a.object_id = pg_temp.ck(p_o) and a.request_id = pg_temp.ck_k(p_n);
  return v;
end $$;
create function pg_temp.aux64(p_actor text, p_role text, p_o text, p_before text, p_after text, p_unlocked boolean,
                              p_completed boolean, p_owner text) returns text language plpgsql as $$
declare r record;
begin
  perform pg_temp.ck_owner();
  select o.kind::text as kind, o.visit_id, v.token_no, o.center_id into r
    from public.orders o join public.visits v on v.id = o.visit_id where o.id = pg_temp.ck(p_o);
  return format('n=1 actor=%s role=%s type=order center=%s reason=null before=%s after=%s', p_actor, p_role,
                pg_temp.lbl64(r.center_id), jsonb_build_object('state', p_before)::text,
                jsonb_build_object('state', p_after, 'kind', r.kind, 'visit_id', r.visit_id, 'token_no', r.token_no,
                                   'owner_id', case when p_owner is null then null else pg_temp.ck(p_owner) end,
                                   'shake_unlocked', p_unlocked, 'visit_completed', p_completed)::text);
end $$;
-- the stored response of actor + key ('<none>' when nothing is stored) and its action
create function pg_temp.idem64(p_actor text, p_n int) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select i.action || ' ' || i.response::text into v from public.idempotency_keys i
   where i.actor_id = pg_temp.ck(p_actor) and i.key = pg_temp.ck_k(p_n) and i.request_hash = pg_temp.ck_h(p_n);
  return coalesce(v, '<none>');
end $$;
create function pg_temp.vs64(p_visit text) returns text language sql stable as $$
  select format('%s/%s tea=%s shake=%s', v.status, coalesce(v.end_reason::text, 'null'),
                (select o.state from public.orders o where o.visit_id = v.id and o.kind = 'tea'),
                (select o.state from public.orders o where o.visit_id = v.id and o.kind = 'shake'))
    from public.visits v where v.id = pg_temp.ck(p_visit) $$;

-- =====================================================================================================================
-- Part 1 — A5: start and step (52)

-- catalog (1) -------------------------------------------------------------------------------------------------------
select ok(to_regprocedure('public.queue_start_order(uuid, uuid, text, uuid)') is not null,
  '0064 A5: public.queue_start_order(uuid, uuid, text, uuid) exists');

-- setup (1): W: V1, V2 (members), G3 (guest), V4; V: VV1; E (Pago_Pago): E1, E2 -------------------------------------
create temp table s64 (i int primary key, r text);
insert into pg_temp.s64 values (1, pg_temp.ci64(80, 1, 'W', 'V1'));
insert into pg_temp.s64 values (2, pg_temp.ci64(81, 2, 'W', 'V2'));
insert into pg_temp.s64 values (3, pg_temp.gv64('u70', 3, 'W', 'G3'));
insert into pg_temp.s64 values (4, pg_temp.ci64(82, 4, 'W', 'V4'));
insert into pg_temp.s64 values (5, pg_temp.ci64(84, 5, 'V', 'VV1'));
insert into pg_temp.s64 values (6, pg_temp.ci64(88, 6, 'E', 'E1'));
insert into pg_temp.s64 values (7, pg_temp.ci64(89, 7, 'E', 'E2'));
select is((select string_agg(r, ' ' order by i) from pg_temp.s64), 'V1=1 V2=2 G3=3 V4=4 VV1=1 E1=1 E2=2',
  '0064 setup (guard): check-ins and a guest visit accepted, tokens in order (W 1–4, V 1, E 1–2)');

-- (0) shape → invalid_request (5), (2) gate (1), (3) order / authZ (3), nothing stored (1) --------------------------
select is(pg_temp.start64r(null, pg_temp.ck_k(10), pg_temp.ck_h(10), pg_temp.ck('o:V1:tea')), pg_temp.err64('invalid_request'),
  '0064 start (0): null actor → invalid_request');
select is(pg_temp.start64r(pg_temp.ck('u70'), null, pg_temp.ck_h(10), pg_temp.ck('o:V1:tea')), pg_temp.err64('invalid_request'),
  '0064 start (0): null key → invalid_request');
select is(pg_temp.start64r(pg_temp.ck('u70'), pg_temp.ck_k(10), null, pg_temp.ck('o:V1:tea')), pg_temp.err64('invalid_request'),
  '0064 start (0): null hash → invalid_request');
select is(pg_temp.start64r(pg_temp.ck('u70'), pg_temp.ck_k(10), 'abc', pg_temp.ck('o:V1:tea')), pg_temp.err64('invalid_request'),
  '0064 start (0): malformed hash → invalid_request');
select is(pg_temp.start64r(pg_temp.ck('u70'), pg_temp.ck_k(10), pg_temp.ck_h(10), null), pg_temp.err64('invalid_request'),
  '0064 start (0): null order → invalid_request');
select is(pg_temp.st64('u77', 11, 'o:V1:tea'), pg_temp.err64('pin_change_required'),
  '0064 start (2): staff with a pending PIN change → pin_change_required');
select is(pg_temp.start64r(pg_temp.ck('u70'), pg_temp.ck_k(12), pg_temp.ck_h(12), '00000000-0000-4000-8000-0000000cde64'),
  pg_temp.err64('not_found'), '0064 start (3): unknown order → not_found');
select is(pg_temp.st64('u78', 13, 'o:V1:tea'), pg_temp.err64('forbidden'),
  '0064 start (3): a member of W without a staff role → forbidden');
select is(pg_temp.st64('u74', 14, 'o:V1:tea'), pg_temp.err64('forbidden'),
  '0064 start (3): staff of V only, on an order at W → forbidden');
select is(
  format('start_rows=%s audit=%s V1=%s',
         (select count(*) from public.idempotency_keys where action = 'order.start'),
         (select count(*) from public.audit_events where action = 'order.advanced'), pg_temp.own64('o:V1:tea')),
  'start_rows=0 audit=0 V1=queued|owner=-|since=null|prep=null|ready=null',
  '0064 (0)/(2)/(3) refusals (guard): nothing written, nothing stored');

-- AC-7 FIFO (2) -----------------------------------------------------------------------------------------------------
select is(pg_temp.st64('u70', 20, 'o:V2:tea'), pg_temp.nn64('not_next', 'v:V1'),
  '0064 AC-7: S1 starts V2''s tea while V1''s (older) is queued → not_next {tokenNo 1}');
select is(pg_temp.own64('o:V2:tea') || ' ' || pg_temp.na64('o:V2:tea') || ' ' || pg_temp.idem64('u70', 20),
  'queued|owner=-|since=null|prep=null|ready=null 0 order.start ' || pg_temp.nn64('not_next', 'v:V1')::text,
  '0064 AC-7: not_next changes nothing, writes no audit row and is stored under order.start');

-- AC-6 start (3), AC-11 (3), AC-8 (2) ---------------------------------------------------------------------------------
select is(pg_temp.st64('u70', 21, 'o:V1:tea'), pg_temp.ok64('o:V1:tea', false, 'preparing', 'active', 'preparing', 'locked', 'u70'),
  '0064 AC-6: S1 starts the FIFO-first V1 tea → {ok, noop:false, …, state preparing, ownerId S1}');
select is(pg_temp.own64('o:V1:tea'), 'preparing|owner=u70|since=now|prep=now|ready=null',
  '0064 AC-6/AC-3: V1 tea preparing, owner S1, owner_since = preparing_at = now()');
select is(pg_temp.au64('o:V1:tea', 21), pg_temp.aux64('u70', 'staff', 'o:V1:tea', 'queued', 'preparing', false, false, 'u70'),
  '0064 AC-6: exactly one order.advanced row (actor S1, staff, before {state queued}, after {…, owner_id S1})');
select is(pg_temp.st64('u71', 22, 'o:V1:tea'), pg_temp.sc64('v:V1', 'preparing', 'active'),
  '0064 AC-11: S2 starts V1''s tea, owned by S1 → state_changed {currentState preparing, tokenNo, visitStatus active}');
select is(pg_temp.st64('u70', 23, 'o:V1:tea'), pg_temp.ok64('o:V1:tea', true, 'preparing', 'active', 'preparing', 'locked', 'u70'),
  '0064 AC-11: S1 (the owner) re-sends start with a new key → noop:true');
select is(pg_temp.na64('o:V1:tea') || ' ' || pg_temp.idem64('u71', 22) || ' | ' || pg_temp.idem64('u70', 23),
  '1 order.start ' || pg_temp.sc64('v:V1', 'preparing', 'active')::text || ' | order.start '
  || pg_temp.ok64('o:V1:tea', true, 'preparing', 'active', 'preparing', 'locked', 'u70')::text,
  '0064 AC-11: the state_changed and the noop write no audit row (still 1) and are stored');
select is(pg_temp.st64('u70', 24, 'o:V2:tea'), pg_temp.ote64('o:V1:tea'),
  '0064 AC-8/AC-4: S1 (holding V1''s tea) starts V2''s tea → open_token_exists {tokenNo, kind, orderId, centerId, centerName} of V1''s tea');
select is(pg_temp.own64('o:V2:tea') || ' ' || pg_temp.idem64('u70', 24),
  'queued|owner=-|since=null|prep=null|ready=null order.start ' || pg_temp.ote64('o:V1:tea')::text,
  '0064 AC-8: open_token_exists changes nothing and is stored');

-- V2 starts; AC-7 guests share the queue (2); AC-4 across centres (1); AC-7 another centre never blocks (1) -----------
select is(pg_temp.st64('u71', 25, 'o:V2:tea'), pg_temp.ok64('o:V2:tea', false, 'preparing', 'active', 'preparing', 'locked', 'u71'),
  '0064 AC-6: S2 starts V2''s tea (now FIFO-first) → ok, ownerId S2');
select is(pg_temp.st64('u73', 26, 'o:V4:tea'), pg_temp.nn64('not_next', 'v:G3'),
  '0064 AC-7: S3 starts V4''s tea while guest G3''s (older) is queued → not_next {tokenNo 3} (member and guest orders share one queue)');
select is(pg_temp.st64('u73', 27, 'o:G3:tea'), pg_temp.ok64('o:G3:tea', false, 'preparing', 'active', 'preparing', 'locked', 'u73'),
  '0064 AC-6/AC-7: S3 starts the guest''s tea → ok, ownerId S3');
select is(pg_temp.st64('u73', 28, 'o:VV1:tea'), pg_temp.ote64('o:G3:tea'),
  '0064 AC-4: S3 (staff at W and V, holding G3''s tea at W) starts VV1''s tea at V → open_token_exists naming the W token (centerName E2E Q64 W)');
select is(pg_temp.st64('u74', 29, 'o:VV1:tea'), pg_temp.ok64('o:VV1:tea', false, 'preparing', 'active', 'preparing', 'locked', 'u74'),
  '0064 AC-7: SV starts VV1''s tea at V while V4''s tea at W is queued → ok (another centre never blocks)');

-- AC-12 owner-only step (4), AC-13 Tea done by anyone (2), shake served (1), AC-14 (1) -------------------------------
select is(pg_temp.sp64('u71', 30, 'o:V1:tea', 'preparing'), pg_temp.nn64('not_owner', 'v:V1'),
  '0064 AC-12: S2 (not the owner) steps V1''s tea preparing → not_owner {tokenNo}');
select is(pg_temp.own64('o:V1:tea') || ' ' || pg_temp.na64('o:V1:tea') || ' ' || pg_temp.idem64('u71', 30),
  'preparing|owner=u70|since=now|prep=now|ready=null 1 order.advance ' || pg_temp.nn64('not_owner', 'v:V1')::text,
  '0064 AC-12: not_owner changes nothing, writes no audit row and is stored under order.advance');
select is(pg_temp.sp64('u70', 31, 'o:V1:tea', 'preparing'), pg_temp.ok64('o:V1:tea', false, 'ready', 'active', 'ready', 'locked', 'u70'),
  '0064 AC-12: S1 (the owner) steps preparing → ready; ownerId S1');
select is(pg_temp.sp64('u70', 32, 'o:V1:tea', 'ready') || jsonb_build_object('row', pg_temp.own64('o:V1:tea')),
  pg_temp.ok64('o:V1:tea', false, 'served', 'active', 'served', 'locked', null)
  || jsonb_build_object('row', 'served|owner=u70|since=now|prep=now|ready=now'),
  '0064 AC-12: S1 steps ready → served: the shake stays locked (Post-serve), ownerId null; the owner stays on the row as history');
select is(pg_temp.sp64('u71', 33, 'o:V1:tea', 'served'), pg_temp.ok64('o:V1:tea', false, 'completed', 'active', 'completed', 'queued', null),
  '0064 AC-13: S2 (not the owner, holding V2''s tea) steps V1''s tea served → completed; the shake unlocks (queued)');
select is(pg_temp.au64('o:V1:tea', 33), pg_temp.aux64('u71', 'staff', 'o:V1:tea', 'served', 'completed', true, false, 'u70'),
  '0064 AC-13: one order.advanced row by S2 with after.owner_id = the historical owner S1 and shake_unlocked true');
select is(pg_temp.sp64('u70', 34, 'o:V1:shake', 'served') || jsonb_build_object('stored', pg_temp.idem64('u70', 34)),
  pg_temp.err64('invalid_transition') || jsonb_build_object('stored', '<none>'),
  '0064 AC-13: step on a shake with expectedState served → invalid_transition, not stored');
select is(pg_temp.sp64('u70', 35, 'o:V4:tea', 'queued') || jsonb_build_object('stored', pg_temp.idem64('u70', 35), 'row', pg_temp.own64('o:V4:tea')),
  pg_temp.err64('invalid_transition') || jsonb_build_object('stored', '<none>', 'row', 'queued|owner=-|since=null|prep=null|ready=null'),
  '0064 AC-14: step with expectedState queued (direct SQL) → invalid_transition, not stored, nothing moved');

-- shake (2) and visit_not_active (1) -----------------------------------------------------------------------------------
select is(pg_temp.st64('u70', 36, 'o:V1:shake'), pg_temp.ok64('o:V1:shake', false, 'preparing', 'active', 'completed', 'preparing', 'u70'),
  '0064 AC-6/AC-7: S1 (free again) starts V1''s shake while V4''s tea is queued → ok (another kind never blocks)');
-- A5 fix: the writes run in their own statements and the reads (vs64, open64, the refund count: SQL STABLE, so they
-- see the snapshot of the statement that calls them) run in later statements; w64 keeps each result by key
create temp table w64 (k text primary key, r text);
insert into pg_temp.w64 values ('37', pg_temp.sp64('u70', 37, 'o:V1:shake', 'preparing')::text);
insert into pg_temp.w64 values ('38', pg_temp.sp64('u70', 38, 'o:V1:shake', 'ready')::text);
select is(format('%s %s | %s', (select r from pg_temp.w64 where k = '37')::jsonb ->> 'state',
                 (select r from pg_temp.w64 where k = '38')::jsonb::text, pg_temp.vs64('v:V1')),
  'ready ' || pg_temp.ok64('o:V1:shake', false, 'served', 'completed', 'completed', 'served', null)::text
  || ' | completed/served tea=completed shake=served',
  '0064 AC-12: S1 steps the shake preparing → ready → served; the served shake completes the visit (end_reason served)');
select is(pg_temp.st64('u71', 39, 'o:V1:tea'), jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', 'completed', 'endReason', 'served'),
  '0064: start on an order of a completed visit → visit_not_active {completed, served} (before the open-token check)');

-- AC-15 member tea_done from ready (2) ---------------------------------------------------------------------------------
select is(format('%s | %s', pg_temp.sp64('u71', 40, 'o:V2:tea', 'preparing') ->> 'state', pg_temp.done64('u81', 41, 'v:V2')::text),
  'ready | ' || pg_temp.sc64('v:V2', 'ready', 'active')::text,
  '0064 AC-15: V2''s tea ready; the member''s Done with tea → state_changed {currentState ready} (tea_done stays from served only)');
insert into pg_temp.w64 values ('42', pg_temp.sp64('u71', 42, 'o:V2:tea', 'ready')::text);
insert into pg_temp.w64 values ('42vs', pg_temp.vs64('v:V2'));
insert into pg_temp.w64 values ('43', pg_temp.done64('u81', 43, 'v:V2')::text);
select is(format('%s | %s', (select r from pg_temp.w64 where k = '42')::jsonb ->> 'state', (select r from pg_temp.w64 where k = '42vs'))
          || ' | ' || ((select r from pg_temp.w64 where k = '43')::jsonb ->> 'state') || ' ' || pg_temp.vs64('v:V2'),
  'served | active/null tea=served shake=locked | completed active/null tea=completed shake=queued',
  '0064 AC-15: after S2''s ready → served the member''s Done with tea completes the tea and unlocks the shake');

-- AC-18 cancel frees the owner (3), ready shake refundable (1), guest ready cancelled (1) --------------------------------
select is(format('%s %s', pg_temp.st64('u71', 44, 'o:V4:tea') ->> 'state', pg_temp.cancel64('u72', 45, 'v:V4', false) ->> 'ok'),
  'preparing true',
  '0064 AC-18 setup: S2 starts V4''s tea (FIFO-first); CA cancels V4 without refund → ok');
select is(pg_temp.own64('o:V4:tea') || ' open=' || pg_temp.open64('u71') || ' ' || pg_temp.vs64('v:V4'),
  'cancelled|owner=u71|since=now|prep=now|ready=null open=0 cancelled/staff_cancelled tea=cancelled shake=cancelled',
  '0064 AC-18: the preparing tea is cancelled, keeps S2 as history and no longer counts as S2''s open order');
select pg_temp.ci64(83, 46, 'W', 'V5');  -- own statement: pg_temp.ck is STABLE and sees labels of earlier statements only
select is(format('%s | %s', pg_temp.tok64('v:V5'), pg_temp.st64('u71', 47, 'o:V5:tea') ->> 'ownerId'),
  '5 | ' || pg_temp.ck('u71')::text,
  '0064 AC-18: S2 starts the next token at once (V5) → ok, ownerId S2 (the owner was freed)');
insert into pg_temp.w64 values ('48', pg_temp.st64('u70', 48, 'o:V2:shake')::text);
insert into pg_temp.w64 values ('49', pg_temp.sp64('u70', 49, 'o:V2:shake', 'preparing')::text);
insert into pg_temp.w64 values ('50', pg_temp.cancel64('u72', 50, 'v:V2', true)::text);
select is(
  format('%s %s %s', (select r from pg_temp.w64 where k = '48')::jsonb ->> 'state',
         (select r from pg_temp.w64 where k = '49')::jsonb ->> 'state',
         (select jsonb_build_object('ok', r ->> 'ok', 'shake', r ->> 'shakeState', 'refund', (r ->> 'refundEntryId') is not null)
            from (select (select r from pg_temp.w64 where k = '50')::jsonb as r) x)::text)
  || format(' open=%s refunds=%s', pg_temp.open64('u70'),
            (select count(*) from public.credit_ledger e where e.visit_id = pg_temp.ck('v:V2') and e.entry_type = 'refund')),
  'preparing ready {"ok": "true", "shake": "cancelled", "refund": true} open=0 refunds=1',
  '0064 AC-18: S1 takes V2''s shake to ready; CA cancels V2 with refund → the ready shake is cancelled, one refund (D-55), S1 freed');
insert into pg_temp.w64 values ('51', pg_temp.sp64('u73', 51, 'o:G3:tea', 'preparing')::text);
insert into pg_temp.w64 values ('52', pg_temp.cancel64('u72', 52, 'v:G3', false)::text);
select is(
  format('%s %s', (select r from pg_temp.w64 where k = '51')::jsonb ->> 'state', (select r from pg_temp.w64 where k = '52')::jsonb ->> 'ok')
  || ' ' || pg_temp.own64('o:G3:tea') || ' open=' || pg_temp.open64('u73'),
  'ready true cancelled|owner=u73|since=now|prep=now|ready=now open=0',
  '0064 AC-18: the guest''s tea taken to ready by S3; CA cancels the guest visit → the ready tea is cancelled and S3 freed');

-- inactive centre (1) ------------------------------------------------------------------------------------------------
create function pg_temp.inactive64() returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform pg_temp.ck_owner();
  update public.centers set is_active = false where id = pg_temp.ck('V');
  r := pg_temp.st64('u74', 54, 'o:VV2:tea');
  perform pg_temp.ck_owner();
  update public.centers set is_active = true where id = pg_temp.ck('V');
  return r || jsonb_build_object('stored', pg_temp.idem64('u74', 54) <> '<none>');
end $$;
select pg_temp.ci64(85, 53, 'V', 'VV2');
select is(pg_temp.inactive64(), pg_temp.err64('forbidden') || jsonb_build_object('stored', false),
  '0064: start by staff of an inactive centre → forbidden before the claim, not stored (inactive centres grant nothing; center_inactive is the R-7 race, Deno)');

-- AC-7 earlier service day never blocks (1), AC-18 day close frees the owner (1) --------------------------------------
select is(pg_temp.st64('u75', 55, 'o:E1:tea') ->> 'ownerId', pg_temp.ck('u75')::text,
  '0064 AC-18 setup: SE starts E1''s tea at E (Pago_Pago)');
create function pg_temp.newday64() returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  update public.centers set timezone = 'Pacific/Kiritimati' where id = pg_temp.ck('E');
  return pg_temp.ci64(90, 56, 'E', 'E3');
end $$;
create temp table d64 (r text);
insert into pg_temp.d64 select pg_temp.newday64();  -- own statement (labels v:E3 / o:E3:* for the next one)
select is(
  (select r from pg_temp.d64) || ' ' || ((select service_day from public.visits where id = pg_temp.ck('v:E3'))
                                 > (select service_day from public.visits where id = pg_temp.ck('v:E2')))::text
  || ' ' || (pg_temp.st64('u76', 57, 'o:E3:tea') ->> 'state'),
  'E3=1 true preparing',
  '0064 AC-7: after E''s day moves on, E3 (today, token 1) starts although E2''s tea of the earlier service day is still queued');
create function pg_temp.dayclose64() returns text language plpgsql as $$
begin
  perform pg_temp.ck_owner();
  perform private.day_close_visit(pg_temp.ck('v:E1'), 'schedule');
  set constraints all immediate;
  set constraints all deferred;
  return pg_temp.vs64('v:E1') || ' ' || pg_temp.own64('o:E1:tea') || ' open=' || pg_temp.open64('u75');
exception when others then
  return 'raised ' || sqlstate || ' ' || sqlerrm;
end $$;
select is(pg_temp.dayclose64(),
  'cancelled/day_closed tea=cancelled shake=cancelled cancelled|owner=u75|since=now|prep=now|ready=null open=0',
  '0064 AC-18: the day close of E1 (earlier service day) cancels its preparing tea and frees SE');

-- aggregates (3) -----------------------------------------------------------------------------------------------------
select is(
  (select format('starts=%s owner_is_actor=%s before_queued=%s', count(*),
                 bool_and(a.after ->> 'owner_id' = a.actor_id::text)::text, bool_and(a.before = '{"state":"queued"}'::jsonb)::text)
     from public.audit_events a where a.action = 'order.advanced' and a.after ->> 'state' = 'preparing'),
  'starts=10 owner_is_actor=true before_queued=true',
  '0064 AC-6: every start (10 accepts) wrote one order.advanced row with after.owner_id = the actor and before {state queued}');
select is(
  (select format('audit=%s accepts=%s', (select count(*) from public.audit_events where action = 'order.advanced'),
                 (select count(*) from public.idempotency_keys
                   where action in ('order.start', 'order.advance', 'order.tea_done') and response ->> 'ok' = 'true'
                     and response ->> 'noop' = 'false'))),
  'audit=20 accepts=20',
  '0064 AC-21: order.advanced rows = stored non-noop accepts (10 starts, 9 steps, 1 member tea_done)');
select is(
  (select count(*)::int from public.orders o where o.owner_id is not null
     and o.state in ('preparing', 'ready')
     and exists (select 1 from public.orders o2 where o2.owner_id = o.owner_id and o2.id <> o.id
                   and o2.state in ('preparing', 'ready'))),
  0,
  '0064 AC-4: no person holds two open orders anywhere at the end of the file');

-- =====================================================================================================================
-- Part 2 — A6: takeover (public.queue_take_over_order; AC-16, AC-17 single session, AC-18) (27)
-- State after Part 1: W: V5 (token 5, member 83) tea preparing owned by S2 (u71), shake locked; S1 (u70), CA (u72),
-- S3 (u73) hold no open order. Keys 60–99. Writes and the STABLE reads (open64, vs64) run in separate statements.

create function pg_temp.tk64r(p_actor uuid, p_key uuid, p_hash text, p_order uuid, p_expected uuid) returns jsonb
language sql as $$
  select pg_temp.call64(format('select public.queue_take_over_order(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::uuid)',
                               p_actor, p_key, p_hash, p_order, p_expected)) $$;
-- by label: actor, key/hash number, order, expected owner label (null → null)
create function pg_temp.tk64(p_actor text, p_n int, p_order text, p_expected text) returns jsonb language sql as $$
  select pg_temp.tk64r(pg_temp.ck(p_actor), pg_temp.ck_k(p_n), pg_temp.ck_h(p_n), pg_temp.ck(p_order),
                       case when p_expected is null then null else pg_temp.ck(p_expected) end) $$;
-- expected ok / noop of a takeover: {ok, noop, orderId, kind, state, visitId, tokenNo, ownerId}
create function pg_temp.okt64(p_o text, p_noop boolean, p_state text, p_owner text) returns jsonb language plpgsql as $$
declare r record;
begin
  perform pg_temp.ck_owner();
  select o.id, o.kind::text as kind, o.visit_id, v.token_no into r
    from public.orders o join public.visits v on v.id = o.visit_id where o.id = pg_temp.ck(p_o);
  return jsonb_build_object('ok', true, 'noop', p_noop, 'orderId', r.id, 'kind', r.kind, 'state', p_state,
                            'visitId', r.visit_id, 'tokenNo', r.token_no, 'ownerId', pg_temp.ck(p_owner));
end $$;
create function pg_temp.oc64(p_visit text, p_current text) returns jsonb language sql stable as $$
  select jsonb_build_object('ok', false, 'code', 'owner_changed', 'tokenNo', pg_temp.tok64(p_visit),
                            'currentState', p_current) $$;
-- order.taken_over rows of one order (count) and of one order + key (text)
create function pg_temp.nt64(p_o text) returns int language plpgsql as $$
declare v int;
begin
  perform pg_temp.ck_owner();
  select count(*)::int into v from public.audit_events a where a.action = 'order.taken_over' and a.object_id = pg_temp.ck(p_o);
  return v;
end $$;
create function pg_temp.aut64(p_o text, p_n int) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.ck_owner();
  select format('n=%s actor=%s role=%s type=%s object=%s center=%s reason=%s before=%s after=%s', count(*),
                string_agg(pg_temp.lbl64(a.actor_id), ','), string_agg(a.actor_role, ','), string_agg(a.object_type, ','),
                string_agg(pg_temp.lbl64(a.object_id), ','), string_agg(pg_temp.lbl64(a.center_id), ','),
                coalesce(string_agg(a.reason, ','), 'null'), string_agg(a.before::text, ','), string_agg(a.after::text, ','))
    into v from public.audit_events a
   where a.action = 'order.taken_over' and a.object_id = pg_temp.ck(p_o) and a.request_id = pg_temp.ck_k(p_n);
  return v;
end $$;
create function pg_temp.autx64(p_actor text, p_role text, p_o text, p_state text, p_from text) returns text
language plpgsql as $$
declare r record;
begin
  perform pg_temp.ck_owner();
  select o.kind::text as kind, o.visit_id, v.token_no, o.center_id into r
    from public.orders o join public.visits v on v.id = o.visit_id where o.id = pg_temp.ck(p_o);
  return format('n=1 actor=%s role=%s type=order object=%s center=%s reason=null before=%s after=%s', p_actor, p_role,
                p_o, pg_temp.lbl64(r.center_id),
                jsonb_build_object('owner_id', pg_temp.ck(p_from), 'state', p_state)::text,
                jsonb_build_object('owner_id', pg_temp.ck(p_actor), 'state', p_state, 'kind', r.kind,
                                   'visit_id', r.visit_id, 'token_no', r.token_no)::text);
end $$;

-- catalog (1) -------------------------------------------------------------------------------------------------------
select ok(to_regprocedure('public.queue_take_over_order(uuid, uuid, text, uuid, uuid)') is not null,
  '0064 A6: public.queue_take_over_order(uuid, uuid, text, uuid, uuid) exists');

-- (0) shape (2), (2) gate (1), (3) not_found / forbidden (2), nothing stored (1) -------------------------------------
select is(pg_temp.tk64r(pg_temp.ck('u70'), pg_temp.ck_k(60), pg_temp.ck_h(60), pg_temp.ck('o:V5:tea'), null),
  pg_temp.err64('invalid_request'), '0064 takeover (0): null expected owner → invalid_request');
select is(pg_temp.tk64r(pg_temp.ck('u70'), pg_temp.ck_k(60), pg_temp.ck_h(60), null, pg_temp.ck('u71')),
  pg_temp.err64('invalid_request'), '0064 takeover (0): null order → invalid_request');
select is(pg_temp.tk64('u77', 61, 'o:V5:tea', 'u71'), pg_temp.err64('pin_change_required'),
  '0064 takeover (2): staff with a pending PIN change → pin_change_required');
select is(pg_temp.tk64r(pg_temp.ck('u70'), pg_temp.ck_k(60), pg_temp.ck_h(60), '00000000-0000-4000-8000-0000000cde64',
                        pg_temp.ck('u71')),
  pg_temp.err64('not_found'), '0064 takeover (3): unknown order → not_found');
select is(pg_temp.tk64('u74', 62, 'o:V5:tea', 'u71'), pg_temp.err64('forbidden'),
  '0064 takeover (3): staff of V only, on an order at W → forbidden');
select is(
  format('takeover_rows=%s audit=%s V5=%s', (select count(*) from public.idempotency_keys where action = 'order.takeover'),
         (select count(*) from public.audit_events where action = 'order.taken_over'), pg_temp.own64('o:V5:tea')),
  'takeover_rows=0 audit=0 V5=preparing|owner=u71|since=now|prep=now|ready=null',
  '0064 takeover (0)/(2)/(3) refusals: nothing written, nothing stored');

-- state_changed on a locked order (1) ----------------------------------------------------------------------------------
select is(pg_temp.tk64('u70', 63, 'o:V5:shake', 'u71') || jsonb_build_object('stored', pg_temp.idem64('u70', 63) <> '<none>'),
  pg_temp.sc64('v:V5', 'locked', 'active') || jsonb_build_object('stored', true),
  '0064 AC-16: takeover of a locked shake → state_changed {currentState locked, tokenNo, visitStatus active}, stored');

-- AC-16 success (4), replay (1), noop (2) ------------------------------------------------------------------------------
select is(pg_temp.tk64('u70', 64, 'o:V5:tea', 'u71'), pg_temp.okt64('o:V5:tea', false, 'preparing', 'u70'),
  '0064 AC-16: S1 (no open order) takes over V5''s preparing tea from S2 → {ok, noop:false, orderId, kind, state preparing, visitId, tokenNo, ownerId S1}');
select is(pg_temp.own64('o:V5:tea'), 'preparing|owner=u70|since=now|prep=now|ready=null',
  '0064 AC-16: owner → S1, owner_since set, state and preparing_at kept, ready_at still null');
select is(pg_temp.open64('u71') || ' ' || pg_temp.open64('u70'), '0 1',
  '0064 AC-16: S2 no longer holds an open order; S1 holds exactly one');
select is(pg_temp.aut64('o:V5:tea', 64), pg_temp.autx64('u70', 'staff', 'o:V5:tea', 'preparing', 'u71'),
  '0064 AC-16: exactly one order.taken_over row (actor S1, staff, object the order, centre W, reason null, before {owner_id S2, state}, after {owner_id S1, state, kind, visit_id, token_no})');
select is(pg_temp.tk64('u70', 64, 'o:V5:tea', 'u71') || jsonb_build_object('audit', pg_temp.nt64('o:V5:tea')),
  pg_temp.okt64('o:V5:tea', false, 'preparing', 'u70') || jsonb_build_object('audit', 1),
  '0064 AC-23: the same key and body replays the stored ok (noop:false), no second audit row');
select is(pg_temp.tk64('u70', 65, 'o:V5:tea', 'u70'), pg_temp.okt64('o:V5:tea', true, 'preparing', 'u70'),
  '0064 AC-16: S1 (already the owner) takes over again with a new key → ok noop:true');
select is(pg_temp.tk64('u70', 66, 'o:V5:tea', 'u71') || jsonb_build_object('audit', pg_temp.nt64('o:V5:tea'),
                                                                          'stored', pg_temp.idem64('u70', 66)),
  pg_temp.okt64('o:V5:tea', true, 'preparing', 'u70')
  || jsonb_build_object('audit', 1, 'stored', 'order.takeover ' || pg_temp.okt64('o:V5:tea', true, 'preparing', 'u70')::text),
  '0064 AC-16: the owner check comes before the expected-owner check (stale expectedOwnerId S2 → still noop), stored, no audit row');

-- AC-17 single session: (i) after the takeover the old owner's Ready → not_owner (1) ----------------------------------
select is(pg_temp.sp64('u71', 67, 'o:V5:tea', 'preparing') || jsonb_build_object('row', pg_temp.own64('o:V5:tea')),
  pg_temp.nn64('not_owner', 'v:V5') || jsonb_build_object('row', 'preparing|owner=u70|since=now|prep=now|ready=null'),
  '0064 AC-17 (i): S2 (the previous owner) steps preparing after the takeover → not_owner; the order stays with S1');

-- AC-17 (ii) the owner's Ready first, then the takeover succeeds on ready (3) ------------------------------------------
insert into pg_temp.w64 values ('68', pg_temp.sp64('u70', 68, 'o:V5:tea', 'preparing')::text);
select is(pg_temp.tk64('u72', 69, 'o:V5:tea', 'u70'), pg_temp.okt64('o:V5:tea', false, 'ready', 'u72'),
  '0064 AC-17 (ii): S1 marks V5''s tea ready; CA (centre admin) takes it over → ok, state ready, ownerId CA');
select is(((select r from pg_temp.w64 where k = '68')::jsonb ->> 'state') || ' ' || pg_temp.own64('o:V5:tea'),
  'ready ready|owner=u72|since=now|prep=now|ready=now',
  '0064 AC-17 (ii): the tea stays ready (ready_at kept), owner CA');
select is(pg_temp.aut64('o:V5:tea', 69), pg_temp.autx64('u72', 'center_admin', 'o:V5:tea', 'ready', 'u70'),
  '0064 AC-17 (ii): one order.taken_over row by CA (role center_admin), before {owner_id S1, state ready}');

-- owner_changed before open_token_exists (3) ---------------------------------------------------------------------------
select pg_temp.ci64(80, 70, 'W', 'V6');  -- own statement (labels v:V6 / o:V6:*)
select is(pg_temp.st64('u71', 71, 'o:V6:tea') ->> 'ownerId', pg_temp.ck('u71')::text,
  '0064 setup: S2 starts V6''s tea (FIFO-first) and now holds an open order');
select is(pg_temp.tk64('u71', 72, 'o:V5:tea', 'u70') || jsonb_build_object('stored', pg_temp.idem64('u71', 72) <> '<none>',
                                                                         'row', pg_temp.own64('o:V5:tea')),
  pg_temp.oc64('v:V5', 'ready') || jsonb_build_object('stored', true, 'row', 'ready|owner=u72|since=now|prep=now|ready=now'),
  '0064 AC-16: S2 (holding V6''s tea) takes over V5 expecting S1 (owner is CA) → owner_changed {tokenNo, currentState ready}, checked before open_token_exists; stored; nothing changed');
select is(pg_temp.tk64('u71', 73, 'o:V5:tea', 'u72') || jsonb_build_object('stored', pg_temp.idem64('u71', 73) <> '<none>',
                                                                         'row', pg_temp.own64('o:V5:tea')),
  pg_temp.ote64('o:V6:tea') || jsonb_build_object('stored', true, 'row', 'ready|owner=u72|since=now|prep=now|ready=now'),
  '0064 AC-16/AC-4: S2 takes over V5 expecting CA while holding V6''s tea → open_token_exists naming V6''s tea; stored; nothing changed');

-- AC-18 cancel frees the taker; a cancelled visit refuses takeover (3) ---------------------------------------------------
insert into pg_temp.w64 values ('74', pg_temp.cancel64('u73', 74, 'v:V5', false)::text);
select is(((select r from pg_temp.w64 where k = '74')::jsonb ->> 'ok') || ' ' || pg_temp.own64('o:V5:tea')
          || ' open=' || pg_temp.open64('u72'),
  'true cancelled|owner=u72|since=now|prep=now|ready=now open=0',
  '0064 AC-18: S3 cancels V5 → the ready tea is cancelled, keeps CA as history, CA holds no open order');
select is(pg_temp.tk64('u70', 75, 'o:V5:tea', 'u72'),
  jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', 'cancelled', 'endReason', 'staff_cancelled'),
  '0064 AC-16/AC-18: takeover on an order of a cancelled visit → visit_not_active {cancelled, staff_cancelled}');
select is(pg_temp.tk64('u72', 76, 'o:V6:tea', 'u71'), pg_temp.okt64('o:V6:tea', false, 'preparing', 'u72'),
  '0064 AC-18: CA (freed by the cancel) takes over V6''s tea from S2 → ok');

-- state_changed on a served order (1) ----------------------------------------------------------------------------------
insert into pg_temp.w64 values ('77', pg_temp.sp64('u72', 77, 'o:V6:tea', 'preparing')::text);
insert into pg_temp.w64 values ('78', pg_temp.sp64('u72', 78, 'o:V6:tea', 'ready')::text);
select is(((select r from pg_temp.w64 where k = '78')::jsonb ->> 'state') || ' '
          || pg_temp.tk64('u70', 79, 'o:V6:tea', 'u72')::text,
  'served ' || pg_temp.sc64('v:V6', 'served', 'active')::text,
  '0064 AC-16: takeover of a served tea (visit active) → state_changed {currentState served, tokenNo, visitStatus active}');

-- aggregates (2) -----------------------------------------------------------------------------------------------------
select is(
  (select format('rows=%s accepts=%s distinct_owners=%s open_state=%s reason_null=%s', count(*),
                 (select count(*) from public.idempotency_keys
                   where action = 'order.takeover' and response ->> 'ok' = 'true' and response ->> 'noop' = 'false'),
                 bool_and(a.before ->> 'owner_id' is not null and a.after ->> 'owner_id' is not null
                          and a.before ->> 'owner_id' <> a.after ->> 'owner_id')::text,
                 bool_and(a.after ->> 'state' in ('preparing', 'ready') and a.before ->> 'state' = a.after ->> 'state')::text,
                 bool_and(a.reason is null)::text)
     from public.audit_events a where a.action = 'order.taken_over'),
  'rows=3 accepts=3 distinct_owners=true open_state=true reason_null=true',
  '0064 AC-16 / reconciliation 8e: order.taken_over rows = stored non-noop takeovers (3); owners non-null and different, state preparing/ready and unchanged, no reason');
select is(
  (select count(*)::int from public.orders o where o.owner_id is not null
     and o.state in ('preparing', 'ready')
     and exists (select 1 from public.orders o2 where o2.owner_id = o.owner_id and o2.id <> o.id
                   and o2.state in ('preparing', 'ready'))),
  0,
  '0064 AC-4: no person holds two open orders anywhere after the takeovers');

select * from finish();
rollback;
