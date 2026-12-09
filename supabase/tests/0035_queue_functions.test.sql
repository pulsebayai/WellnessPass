-- 05 step A8 (M2): public.queue_advance_order and public.member_complete_tea (part 1 of 0035; part 2 = A9 cancel /
-- refund, appended later). Spec: Data model → "M2 functions" (signatures, steps (0)–(7), lock order), API → "Error
-- codes" (codes, extras, stored column), AC-1, AC-2, AC-3, AC-4, AC-5 (the sequential, deterministic halves of the
-- revised race bullets: "never a skipped edge", "audit rows = transitions", a stale expected state → state_changed,
-- consecutive edges from two phones both succeed; the concurrent halves are A16), AC-6, AC-7, AC-8, AC-21; D-22,
-- D-23, D-41, D-56 (platform admin: no queue action without a center role).
-- Signatures (spec M2):
--   public.queue_advance_order(p_actor uuid, p_request_id uuid, p_request_hash text, p_order_id uuid,
--       p_expected_state public.order_state) returns jsonb
--   public.member_complete_tea(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid) returns jsonb
-- Responses (asserted as exact jsonb):
--   ok / noop  {ok:true, noop, orderId, kind, state, visitId, visitStatus, tokenNo, teaState, shakeState}
--              (a noop carries the current values; member_complete_tea answers with the tea order)
--   refusals   {ok:false, code} + extras: state_changed {currentState, tokenNo, visitStatus};
--              visit_not_active {visitStatus, endReason}
--   not stored (no idempotency row): invalid_request, pin_change_required, not_found, forbidden, invalid_transition
--   stored after the claim ('order.advance' / 'order.tea_done'): noop, state_changed, visit_not_active,
--              center_inactive, ok
-- Audit (AC-21): exactly one `order.advanced` row per transition (object_type 'order', object_id = the order,
-- center_id = the order's center, reason null, request_id = the key, actor_role staff | center_admin (the actor's role
-- at that center) or 'self' (member_complete_tea), before {state}, after {state, kind, visit_id, token_no,
-- shake_unlocked, visit_completed}); noops and refusals write none.
-- Calls run as service_role with service-role claims (as queue-action will; pg_temp.call35), so a body that reads
-- auth.uid() instead of p_actor fails here. H-4: every call is followed, as the owner, by `set constraints all
-- immediate` then `set constraints all deferred` inside call35, so a visit/order shape that breaks the deferred
-- invariants (visits_state_consistent, orders_state_consistent, visits_complete) fails on that line; a call or check
-- that raises is reported as {"raised": sqlstate, "message": …} and its effects are rolled back.
-- No case aborts the file (tester A-5): every call goes through call35 (a missing function = 42883 in the response
-- jsonb, one not-ok line), every read through plain owner SQL on existing 04/05 tables.
-- Fixtures: test-utils/isolation_prelude_05.psql + seed05() (personas M member@A, M2 member@A paused, S staff@A, SM
-- staff@A + member@A (own active visit v5:SM@A:now, tea completed, shake queued), CA center_admin@A, CB center_admin@B,
-- PA platform_admin (no center role), T member@A with a pending PIN, MC member@C, SC staff@C (C inactive), XA, XA2;
-- menus mi4:<center>:*) and, new here: SB staff@B (+91 90000 03501) and four members N1–N4 at A (+91 90000
-- 03502–03505, opening balance 5 each), checked in at A through public.member_check_in at the start (H-2: own
-- wallets, one scenario per member). In-transaction, rolled back (H-1). Tests never touch fixture wallets.
-- Red before A8 (A7 built; CI db): the two catalog lines (to_regprocedure null) and every line that calls a new
-- function: 42883 `function public.queue_advance_order(uuid, uuid, text, uuid, order_state) does not exist` /
-- `function public.member_complete_tea(uuid, uuid, text, uuid) does not exist` (the response is {"raised":"42883"}),
-- the state/audit lines after an accept (nothing moved, 0 audit rows), AC-3's re-check-in (active_visit_exists: the
-- first visit never completed) and the AC-21 aggregate lines (0 rows). Green before A8 (guards): the setup line (4
-- check-ins accepted) and the "nothing written" lines after refusals.
begin;
create extension if not exists pgtap with schema extensions;
select plan(95);

\ir test-utils/isolation_prelude_05.psql

-- extra personas (+91 90000 035xx, H-1) -----------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000035001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3501@users.wellnesspass.invalid', '919000003501'),
  ('00000000-0000-4000-8000-000000035002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3502@users.wellnesspass.invalid', '919000003502'),
  ('00000000-0000-4000-8000-000000035003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3503@users.wellnesspass.invalid', '919000003503'),
  ('00000000-0000-4000-8000-000000035004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3504@users.wellnesspass.invalid', '919000003504'),
  ('00000000-0000-4000-8000-000000035005', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3505@users.wellnesspass.invalid', '919000003505');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000035001', 'E2E Q35 Staff B',  '+919000003501'),
  ('00000000-0000-4000-8000-000000035002', 'E2E Q35 Member 1', '+919000003502'),
  ('00000000-0000-4000-8000-000000035003', 'E2E Q35 Member 2', '+919000003503'),
  ('00000000-0000-4000-8000-000000035004', 'E2E Q35 Member 3', '+919000003504'),
  ('00000000-0000-4000-8000-000000035005', 'E2E Q35 Member 4', '+919000003505');
insert into public.auth_pins (user_id, pin_hash, must_change_pin) values
  ('00000000-0000-4000-8000-000000035001', 'x', false),
  ('00000000-0000-4000-8000-000000035002', 'x', false),
  ('00000000-0000-4000-8000-000000035003', 'x', false),
  ('00000000-0000-4000-8000-000000035004', 'x', false),
  ('00000000-0000-4000-8000-000000035005', 'x', false);
-- SB: staff at B, created by CB
insert into public.role_assignments (id, user_id, role, center_id, created_by) values
  ('00000000-0000-4000-8000-0000000a3501', '00000000-0000-4000-8000-000000035001', 'staff',
   '00000000-0000-4000-8000-0000000c3002', '00000000-0000-4000-8000-000000003007');
-- N1–N4: members at A (consent by CA, as the 03 prelude), opening balance 5 each (one statement per row)
insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
   consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
select format('00000000-0000-4000-8000-0000000351%s', lpad(n::text, 2, '0'))::uuid,
       format('00000000-0000-4000-8000-0000000350%s', lpad(n::text, 2, '0'))::uuid,
       '00000000-0000-4000-8000-0000000c3001', format('+9190000035%s', lpad(n::text, 2, '0')),
       format('E2E Q35 Desk N%s', n - 1), 'active', null, now(), '00000000-0000-4000-8000-000000003006',
       'center_admin', 'r1-draft', '00000000-0000-4000-8000-000000003006'
  from generate_series(2, 5) as g(n);
insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000035202', '00000000-0000-4000-8000-000000035102', '00000000-0000-4000-8000-000000035002', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000035203', '00000000-0000-4000-8000-000000035103', '00000000-0000-4000-8000-000000035003', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000035204', '00000000-0000-4000-8000-000000035104', '00000000-0000-4000-8000-000000035004', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity) values
  ('00000000-0000-4000-8000-000000035205', '00000000-0000-4000-8000-000000035105', '00000000-0000-4000-8000-000000035005', '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
insert into pg_temp.iso_fx (label, id) values
  ('SB',     '00000000-0000-4000-8000-000000035001'),
  ('N1',     '00000000-0000-4000-8000-000000035002'),
  ('N2',     '00000000-0000-4000-8000-000000035003'),
  ('N3',     '00000000-0000-4000-8000-000000035004'),
  ('N4',     '00000000-0000-4000-8000-000000035005'),
  ('m:N1@A', '00000000-0000-4000-8000-000000035102'),
  ('m:N2@A', '00000000-0000-4000-8000-000000035103'),
  ('m:N3@A', '00000000-0000-4000-8000-000000035104'),
  ('m:N4@A', '00000000-0000-4000-8000-000000035105'),
  ('x:unknown', '00000000-0000-4000-8000-0000000fffff');

-- helpers -----------------------------------------------------------------------------------------------------------
-- request key n → fixed uuid; request hash n → 64 lowercase hex (sha256), as queue-action sends
create function pg_temp.k35(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-9000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.h35(p_n int) returns text language sql immutable as $$
  select encode(sha256(convert_to('e2e-t35-request-' || p_n, 'UTF8')), 'hex') $$;

-- one statement returning one jsonb, as service_role with service-role claims (as queue-action), then H-4 as the
-- owner: every deferred check forced (immediate) and deferred again. Any error → {"raised": sqlstate, "message": …},
-- the call's effects rolled back (no abort, A-5).
create function pg_temp.call35(p_sql text) returns jsonb language plpgsql as $$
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

create function pg_temp.adv(p_actor uuid, p_key uuid, p_hash text, p_order uuid, p_expected text) returns jsonb
language sql as $$
  select pg_temp.call35(format(
    'select public.queue_advance_order(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::public.order_state)',
    p_actor, p_key, p_hash, p_order, p_expected)) $$;
create function pg_temp.done(p_actor uuid, p_key uuid, p_hash text, p_visit uuid) returns jsonb language sql as $$
  select pg_temp.call35(format('select public.member_complete_tea(%L::uuid, %L::uuid, %L::text, %L::uuid)',
                               p_actor, p_key, p_hash, p_visit)) $$;
-- by label: actor, key/hash number, order (or visit) label, expected state
create function pg_temp.a35(p_actor text, p_n int, p_order text, p_expected text) returns jsonb language sql as $$
  select pg_temp.adv(pg_temp.fx(p_actor), pg_temp.k35(p_n), pg_temp.h35(p_n), pg_temp.fx(p_order), p_expected) $$;
create function pg_temp.d35(p_actor text, p_n int, p_visit text) returns jsonb language sql as $$
  select pg_temp.done(pg_temp.fx(p_actor), pg_temp.k35(p_n), pg_temp.h35(p_n), pg_temp.fx(p_visit)) $$;

-- check-in at A (member_check_in as service_role, H-4 forced); labels v35:<label>, o35:<label>:tea / :shake
create function pg_temp.ci35(p_user text, p_n int, p_label text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  r := pg_temp.call35(format(
    'select public.member_check_in(%L::uuid, %L::uuid, %L::text, %L, %L::uuid, false, %L::uuid, %L::uuid, null::integer)',
    pg_temp.fx(p_user), pg_temp.k35(p_n), pg_temp.h35(p_n), 'e2e-iso3-a',
    pg_temp.fx('mi4:A:tea'), pg_temp.fx('mi4:A:hot'), pg_temp.fx('mi4:A:shake')));
  if p_label is not null and coalesce((r ->> 'ok')::boolean, false) then
    insert into pg_temp.iso_fx (label, id) values
      ('v35:' || p_label,            (r ->> 'visitId')::uuid),
      ('o35:' || p_label || ':tea',   (r -> 'tea' ->> 'orderId')::uuid),
      ('o35:' || p_label || ':shake', (r -> 'shake' ->> 'orderId')::uuid);
  end if;
  return r;
end $$;

-- expected ok / noop response for an order (ids and token from the rows; states as given)
create function pg_temp.exp35(p_order text, p_noop boolean, p_state text, p_visit_status text, p_tea text,
                              p_shake text) returns jsonb language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_order); r record;
begin
  perform set_config('role', 'none', true);
  select o.id, o.kind::text as kind, o.visit_id, v.token_no into r
    from public.orders o join public.visits v on v.id = o.visit_id where o.id = v_id;
  return jsonb_build_object('ok', true, 'noop', p_noop, 'orderId', r.id, 'kind', r.kind, 'state', p_state,
                            'visitId', r.visit_id, 'visitStatus', p_visit_status, 'tokenNo', r.token_no,
                            'teaState', p_tea, 'shakeState', p_shake);
end $$;
-- expected state_changed for an order
create function pg_temp.sc35(p_order text, p_current text, p_visit_status text) returns jsonb language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_order); v_token int;
begin
  perform set_config('role', 'none', true);
  select v.token_no into v_token from public.orders o join public.visits v on v.id = o.visit_id where o.id = v_id;
  return jsonb_build_object('ok', false, 'code', 'state_changed', 'currentState', p_current, 'tokenNo', v_token,
                            'visitStatus', p_visit_status);
end $$;
create function pg_temp.vna35(p_status text, p_end_reason text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', p_status, 'endReason', p_end_reason) $$;
create function pg_temp.err35(p_code text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code) $$;

-- timestamp → 'null' | 'now' (this transaction) | 'old'
create function pg_temp.tsn(p timestamptz) returns text language sql stable as $$
  select case when p is null then 'null' when p = now() then 'now' else 'old' end $$;

-- a visit's state (as the owner): orders, visit status / end_reason / ended_at, order.advanced rows on its orders
create function pg_temp.row35(p_visit text) returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_visit); v text;
begin
  perform set_config('role', 'none', true);
  select format('tea=%s shake=%s visit=%s/%s ended=%s audit=%s',
                (select o.state from public.orders o where o.visit_id = v_id and o.kind = 'tea'),
                (select o.state from public.orders o where o.visit_id = v_id and o.kind = 'shake'),
                vv.status, coalesce(vv.end_reason::text, 'null'), pg_temp.tsn(vv.ended_at),
                (select count(*) from public.audit_events a
                  where a.action = 'order.advanced'
                    and a.object_id in (select o.id from public.orders o where o.visit_id = v_id)))
    into v from public.visits vv where vv.id = v_id;
  return coalesce(v, '<no visit>');
end $$;

-- an order's timestamps (as the owner)
create function pg_temp.ts35(p_order text) returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_order); v text;
begin
  perform set_config('role', 'none', true);
  select format('state=%s queued_at=%s preparing_at=%s served_at=%s completed_at=%s cancelled_at=%s changed=%s '
                'queued_eq_changed=%s',
                o.state, pg_temp.tsn(o.queued_at), pg_temp.tsn(o.preparing_at), pg_temp.tsn(o.served_at),
                pg_temp.tsn(o.completed_at), pg_temp.tsn(o.cancelled_at), pg_temp.tsn(o.state_changed_at),
                (o.queued_at is not distinct from o.state_changed_at)::text)
    into v from public.orders o where o.id = v_id;
  return coalesce(v, '<no order>');
end $$;

-- the order.advanced audit row(s) of one order + key (as the owner)
create function pg_temp.au35(p_order text, p_n int) returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_order); v text;
begin
  perform set_config('role', 'none', true);
  select format('n=%s actor=%s role=%s type=%s center=%s reason=%s before=%s after=%s',
                count(*), string_agg(pg_temp.lbl(a.actor_id), ','), string_agg(a.actor_role, ','),
                string_agg(a.object_type, ','), string_agg(pg_temp.lbl(a.center_id), ','),
                coalesce(string_agg(a.reason, ','), 'null'), string_agg(a.before::text, ','),
                string_agg(a.after::text, ','))
    into v
    from public.audit_events a
   where a.action = 'order.advanced' and a.object_id = v_id and a.request_id = pg_temp.k35(p_n);
  return v;
end $$;
-- the expected audit text for one transition
create function pg_temp.aux35(p_actor text, p_role text, p_order text, p_center text, p_before text, p_after text,
                              p_unlocked boolean, p_completed boolean) returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_order); r record;
begin
  perform set_config('role', 'none', true);
  select o.kind::text as kind, o.visit_id, v.token_no into r
    from public.orders o join public.visits v on v.id = o.visit_id where o.id = v_id;
  return format('n=1 actor=%s role=%s type=order center=%s reason=null before=%s after=%s',
                p_actor, p_role, p_center, jsonb_build_object('state', p_before)::text,
                jsonb_build_object('state', p_after, 'kind', r.kind, 'visit_id', r.visit_id, 'token_no', r.token_no,
                                   'shake_unlocked', p_unlocked, 'visit_completed', p_completed)::text);
end $$;

-- idempotency rows of one actor + keys (as the owner): count, actions, hash match, stored response
create function pg_temp.idem35(p_actor text, p_ns int[]) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  select format('rows=%s actions=%s', count(*), coalesce(string_agg(distinct i.action, ','), 'none'))
    into v
    from public.idempotency_keys i
   where i.actor_id = pg_temp.fx(p_actor) and i.key in (select pg_temp.k35(n) from unnest(p_ns) n);
  return v;
end $$;
create function pg_temp.stored35(p_actor text, p_n int) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('role', 'none', true);
  select i.response into v from public.idempotency_keys i
   where i.actor_id = pg_temp.fx(p_actor) and i.key = pg_temp.k35(p_n) and i.request_hash = pg_temp.h35(p_n);
  return v;
end $$;

-- global write counters for the two actions (as the owner)
create function pg_temp.gw35() returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  select format('audit=%s idem=%s',
                (select count(*) from public.audit_events where action = 'order.advanced'),
                (select count(*) from public.idempotency_keys where action in ('order.advance', 'order.tea_done')))
    into v;
  return v;
end $$;

-- =================================================================================================================
-- data: seed05 (menus, today's / stale / cancelled visits at A, B, C), then N1–N4 check in at A
-- =================================================================================================================
select pg_temp.seed05();

-- =================================================================================================================
-- S0 catalog (2)
-- =================================================================================================================
select ok(to_regprocedure('public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)') is not null,
  'public.queue_advance_order(uuid, uuid, text, uuid, public.order_state) exists');
select ok(to_regprocedure('public.member_complete_tea(uuid, uuid, text, uuid)') is not null,
  'public.member_complete_tea(uuid, uuid, text, uuid) exists');

-- =================================================================================================================
-- S1 setup guard (1): four check-ins accepted (04 path, unchanged); each visit active, tea queued, shake locked
-- =================================================================================================================
create temp table ci35 (n text primary key, r jsonb);
insert into pg_temp.ci35 (n, r) select 'N1', pg_temp.ci35('N1', 1, 'N1');
insert into pg_temp.ci35 (n, r) select 'N2', pg_temp.ci35('N2', 2, 'N2');
insert into pg_temp.ci35 (n, r) select 'N3', pg_temp.ci35('N3', 3, 'N3');
insert into pg_temp.ci35 (n, r) select 'N4', pg_temp.ci35('N4', 4, 'N4');
select is(
  (select string_agg(c.n || '=' || coalesce(c.r ->> 'ok', c.r::text) || ':' ||
                     coalesce(pg_temp.row35('v35:' || c.n), '?'), '; ' order by c.n) from pg_temp.ci35 c),
  'N1=true:tea=queued shake=locked visit=active/null ended=null audit=0; '
  'N2=true:tea=queued shake=locked visit=active/null ended=null audit=0; '
  'N3=true:tea=queued shake=locked visit=active/null ended=null audit=0; '
  'N4=true:tea=queued shake=locked visit=active/null ended=null audit=0',
  'setup (guard): N1–N4 checked in at A (member_check_in ok); each visit active, tea queued, shake locked, 0 order.advanced rows');

-- =================================================================================================================
-- S2 (0) invalid_request (12): nulls and a malformed hash, before anything else; nothing written, nothing stored
-- =================================================================================================================
select is(pg_temp.adv(null, pg_temp.k35(10), pg_temp.h35(10), pg_temp.fx('o35:N1:tea'), 'queued'),
  pg_temp.err35('invalid_request'), 'advance (0): null actor → invalid_request');
select is(pg_temp.adv(pg_temp.fx('S'), null, pg_temp.h35(10), pg_temp.fx('o35:N1:tea'), 'queued'),
  pg_temp.err35('invalid_request'), 'advance (0): null key → invalid_request');
select is(pg_temp.adv(pg_temp.fx('S'), pg_temp.k35(10), null, pg_temp.fx('o35:N1:tea'), 'queued'),
  pg_temp.err35('invalid_request'), 'advance (0): null hash → invalid_request');
select is(pg_temp.adv(pg_temp.fx('S'), pg_temp.k35(10), 'not-a-sha256-hash', pg_temp.fx('o35:N1:tea'), 'queued'),
  pg_temp.err35('invalid_request'), 'advance (0): malformed hash → invalid_request');
select is(pg_temp.adv(pg_temp.fx('S'), pg_temp.k35(10), pg_temp.h35(10), null, 'queued'),
  pg_temp.err35('invalid_request'), 'advance (0): null order → invalid_request');
select is(pg_temp.adv(pg_temp.fx('S'), pg_temp.k35(10), pg_temp.h35(10), pg_temp.fx('o35:N1:tea'), null),
  pg_temp.err35('invalid_request'), 'advance (0): null expected state → invalid_request');
select is(pg_temp.done(null, pg_temp.k35(11), pg_temp.h35(11), pg_temp.fx('v35:N4')),
  pg_temp.err35('invalid_request'), 'tea_done (0): null actor → invalid_request');
select is(pg_temp.done(pg_temp.fx('N4'), null, pg_temp.h35(11), pg_temp.fx('v35:N4')),
  pg_temp.err35('invalid_request'), 'tea_done (0): null key → invalid_request');
select is(pg_temp.done(pg_temp.fx('N4'), pg_temp.k35(11), null, pg_temp.fx('v35:N4')),
  pg_temp.err35('invalid_request'), 'tea_done (0): null hash → invalid_request');
select is(pg_temp.done(pg_temp.fx('N4'), pg_temp.k35(11), 'ABCDEF', pg_temp.fx('v35:N4')),
  pg_temp.err35('invalid_request'), 'tea_done (0): malformed hash → invalid_request');
select is(pg_temp.done(pg_temp.fx('N4'), pg_temp.k35(11), pg_temp.h35(11), null),
  pg_temp.err35('invalid_request'), 'tea_done (0): null visit → invalid_request');
select is(pg_temp.gw35() || ' ' || pg_temp.row35('v35:N1') || ' | ' || pg_temp.row35('v35:N4'),
  'audit=0 idem=0 tea=queued shake=locked visit=active/null ended=null audit=0 | '
  'tea=queued shake=locked visit=active/null ended=null audit=0',
  'invalid_request (guard): nothing written, nothing stored (0 order.advanced rows, 0 idempotency rows)');

-- =================================================================================================================
-- S3 (2) gate, (3) order / authZ / edge (17): codes before the claim, not stored (AC-7, AC-1 non-edges)
-- =================================================================================================================
select is(pg_temp.a35('T', 20, 'o35:N1:tea', 'queued'), pg_temp.err35('pin_change_required'),
  '(2) T (PIN change pending) → pin_change_required');
select is(pg_temp.a35('S', 21, 'x:unknown', 'queued'), pg_temp.err35('not_found'),
  '(3) S, unknown order → not_found');
select is(pg_temp.a35('SB', 22, 'o35:N1:tea', 'queued'), pg_temp.err35('forbidden'),
  '(3) SB (staff of B) on an order at A → forbidden');
select is(pg_temp.a35('M', 23, 'o35:N1:tea', 'queued'), pg_temp.err35('forbidden'),
  '(3) M (member at A, no staff role) → forbidden');
select is(pg_temp.a35('CB', 24, 'o35:N1:tea', 'queued'), pg_temp.err35('forbidden'),
  '(3) CB (center admin of B) on an order at A → forbidden');
select is(pg_temp.a35('PA', 25, 'o35:N1:tea', 'queued'), pg_temp.err35('forbidden'),
  '(3) PA (platform admin, no staff/center_admin role at A) → forbidden (D-56: no queue action without a center role)');
select is(pg_temp.a35('SC', 26, 'o5:MC@C:now:tea', 'queued'), pg_temp.err35('forbidden'),
  '(3) SC (staff only at inactive C) on an order at C → forbidden before the claim (inactive centers grant nothing)');
-- non-edges (AC-1): tea completed / cancelled / locked; shake locked / served / completed / cancelled
select is(pg_temp.a35('S', 30 + i, o, e), pg_temp.err35('invalid_transition'),
          format('(3) S, %s with expectedState %s (not a staff edge) → invalid_transition', o, e))
  from (values (1, 'o35:N1:tea', 'completed'), (2, 'o35:N1:tea', 'cancelled'), (3, 'o35:N1:tea', 'locked'),
               (4, 'o35:N1:shake', 'locked'), (5, 'o35:N1:shake', 'served'), (6, 'o35:N1:shake', 'completed'),
               (7, 'o35:N1:shake', 'cancelled')) as x(i, o, e)
 order by i;
-- precedence inside (3): not_found, then forbidden, then invalid_transition
select is(pg_temp.a35('SB', 40, 'o35:N1:shake', 'locked'), pg_temp.err35('forbidden'),
  '(3) order: SB with a non-edge expectedState → forbidden (authZ before the edge check)');
select is(pg_temp.a35('S', 41, 'x:unknown', 'locked'), pg_temp.err35('not_found'),
  '(3) order: unknown order with a non-edge expectedState → not_found (the order read first)');
select is(pg_temp.gw35() || ' ' || pg_temp.row35('v35:N1') || ' | ' || pg_temp.row35('v5:MC@C:now'),
  'audit=0 idem=0 tea=queued shake=locked visit=active/null ended=null audit=0 | '
  'tea=queued shake=locked visit=active/null ended=null audit=0',
  '(2)/(3) refusals (guard): nothing written, nothing stored (no idempotency row for any of them)');

-- =================================================================================================================
-- S4 AC-1 + AC-2 + AC-3: N1 walked through every staff edge by S and CA (15), stored (1), checks in again (2)
-- =================================================================================================================
-- tea queued → preparing (S)
select is(pg_temp.a35('S', 101, 'o35:N1:tea', 'queued'),
  pg_temp.exp35('o35:N1:tea', false, 'preparing', 'active', 'preparing', 'locked'),
  'AC-1 S tea queued → preparing: {ok, noop:false, orderId, kind tea, state preparing, visitId, visitStatus active, tokenNo, teaState preparing, shakeState locked}');
select is(pg_temp.ts35('o35:N1:tea') || ' | ' || pg_temp.row35('v35:N1'),
  'state=preparing queued_at=now preparing_at=now served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true | '
  'tea=preparing shake=locked visit=active/null ended=null audit=1',
  'AC-1 tea preparing: preparing_at = state_changed_at = now(); shake still locked; 1 order.advanced row');
select is(pg_temp.au35('o35:N1:tea', 101),
  pg_temp.aux35('S', 'staff', 'o35:N1:tea', 'A', 'queued', 'preparing', false, false),
  'AC-21 audit: 1 order.advanced row (actor S, staff, object the tea order, center A, reason null, before {state}, after {state, kind, visit_id, token_no, shake_unlocked false, visit_completed false})');
-- tea preparing → served (CA)
select is(pg_temp.a35('CA', 102, 'o35:N1:tea', 'preparing'),
  pg_temp.exp35('o35:N1:tea', false, 'served', 'active', 'served', 'locked'),
  'AC-1 CA tea preparing → served: response state served, teaState served, shakeState locked');
select is(pg_temp.ts35('o35:N1:tea') || ' | ' || pg_temp.row35('v35:N1'),
  'state=served queued_at=now preparing_at=now served_at=now completed_at=null cancelled_at=null changed=now queued_eq_changed=true | '
  'tea=served shake=locked visit=active/null ended=null audit=2',
  'AC-1 tea served: served_at = state_changed_at = now(); shake still locked; 2 order.advanced rows');
select is(pg_temp.au35('o35:N1:tea', 102),
  pg_temp.aux35('CA', 'center_admin', 'o35:N1:tea', 'A', 'preparing', 'served', false, false),
  'AC-21 audit: actor CA with actor_role center_admin (the actor''s role at that center)');
-- tea served → completed (S): AC-2 the shake unlocks in the same transaction
select is(pg_temp.a35('S', 103, 'o35:N1:tea', 'served'),
  pg_temp.exp35('o35:N1:tea', false, 'completed', 'active', 'completed', 'queued'),
  'AC-1/AC-2 S tea served → completed: teaState completed, shakeState queued');
select is(pg_temp.ts35('o35:N1:tea') || ' | ' || pg_temp.ts35('o35:N1:shake') || ' | ' || pg_temp.row35('v35:N1'),
  'state=completed queued_at=now preparing_at=now served_at=now completed_at=now cancelled_at=null changed=now queued_eq_changed=true | '
  'state=queued queued_at=now preparing_at=null served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true | '
  'tea=completed shake=queued visit=active/null ended=null audit=3',
  'AC-2 tea completed_at = now(); shake locked → queued with queued_at = state_changed_at = now(); 3 order.advanced rows (the unlock is not a separate audit row)');
select is(pg_temp.au35('o35:N1:tea', 103),
  pg_temp.aux35('S', 'staff', 'o35:N1:tea', 'A', 'served', 'completed', true, false),
  'AC-21 audit: tea → completed has after.shake_unlocked true');
-- shake queued → preparing (S)
select is(pg_temp.a35('S', 104, 'o35:N1:shake', 'queued'),
  pg_temp.exp35('o35:N1:shake', false, 'preparing', 'active', 'completed', 'preparing'),
  'AC-1 S shake queued → preparing: kind shake, state preparing, visitStatus active');
select is(pg_temp.ts35('o35:N1:shake') || ' | ' || pg_temp.row35('v35:N1'),
  'state=preparing queued_at=now preparing_at=now served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true | '
  'tea=completed shake=preparing visit=active/null ended=null audit=4',
  'AC-1 shake preparing: preparing_at = state_changed_at = now(); 4 order.advanced rows');
select is(pg_temp.au35('o35:N1:shake', 104),
  pg_temp.aux35('S', 'staff', 'o35:N1:shake', 'A', 'queued', 'preparing', false, false),
  'AC-21 audit: shake queued → preparing');
-- shake preparing → served (CA): AC-3 the visit completes in the same transaction
select is(pg_temp.a35('CA', 105, 'o35:N1:shake', 'preparing'),
  pg_temp.exp35('o35:N1:shake', false, 'served', 'completed', 'completed', 'served'),
  'AC-1/AC-3 CA shake preparing → served: visitStatus completed');
select is(pg_temp.ts35('o35:N1:shake') || ' | ' || pg_temp.row35('v35:N1'),
  'state=served queued_at=now preparing_at=now served_at=now completed_at=null cancelled_at=null changed=now queued_eq_changed=true | '
  'tea=completed shake=served visit=completed/served ended=now audit=5',
  'AC-3 shake served_at = now(); visit completed, end_reason served, ended_at = now(); 5 order.advanced rows (one per edge)');
select is(pg_temp.au35('o35:N1:shake', 105),
  pg_temp.aux35('CA', 'center_admin', 'o35:N1:shake', 'A', 'preparing', 'served', false, true),
  'AC-21 audit: shake → served has after.visit_completed true');
-- stored (1)
select is(pg_temp.idem35('S', array[101, 103, 104]) || ' ' || pg_temp.idem35('CA', array[102, 105]) || ' '
          || coalesce((pg_temp.stored35('CA', 105) = pg_temp.exp35('o35:N1:shake', false, 'served', 'completed', 'completed', 'served'))::text, 'null'),
  'rows=3 actions=order.advance rows=2 actions=order.advance true',
  'AC-6 each accept stored under action order.advance with its hash; the stored response = the returned one');
-- AC-3: N1 checks in again at A (new visit, new debit, the next token)
create function pg_temp.recheck35() returns text language plpgsql as $$
declare v_next int; r jsonb; v_old uuid := pg_temp.fx('v35:N1');
begin
  perform set_config('role', 'none', true);
  select coalesce(max(v.token_no), 0) + 1 into v_next from public.visits v
   where v.center_id = pg_temp.fx('A') and v.service_day = (select service_day from public.visits where id = v_old);
  r := pg_temp.ci35('N1', 106, 'N1b');
  return format('ok=%s code=%s new_visit=%s token_is_next=%s', r ->> 'ok', coalesce(r ->> 'code', 'none'),
                ((r ->> 'visitId')::uuid is distinct from v_old)::text,
                coalesce(((r ->> 'tokenNo')::int = v_next)::text, 'false'));
end $$;
select is(pg_temp.recheck35(), 'ok=true code=none new_visit=true token_is_next=true',
  'AC-3 N1 checks in again at A after the served shake: accepted, a new visit, token = the next token of the day');
select is(
  (select format('debits=%s balance=%s active=%s', count(*) filter (where e.entry_type = 'debit'), sum(e.quantity),
                 (select count(*) from public.visits v where v.membership_id = pg_temp.fx('m:N1@A') and v.status = 'active'))
     from public.credit_ledger e where e.membership_id = pg_temp.fx('m:N1@A')),
  'debits=2 balance=3 active=1',
  'AC-3 N1 wallet: a second −1 debit (5 − 2 = 3), exactly one active visit');

-- =================================================================================================================
-- S5 AC-4 compare-and-set + AC-5 sequential halves (15): N2 (tea queued, shake locked)
-- =================================================================================================================
select is(pg_temp.a35('S', 201, 'o35:N2:tea', 'queued'),
  pg_temp.exp35('o35:N2:tea', false, 'preparing', 'active', 'preparing', 'locked'),
  'AC-5 phone 1 (S) tea queued → preparing → ok');
select is(pg_temp.a35('CA', 202, 'o35:N2:tea', 'queued'),
  pg_temp.exp35('o35:N2:tea', true, 'preparing', 'active', 'preparing', 'locked'),
  'AC-4/AC-5 phone 2 (CA, other key) same (order, queued) → target already reached → noop:true with the current values');
select is(pg_temp.a35('CA', 203, 'o35:N2:tea', 'preparing'),
  pg_temp.exp35('o35:N2:tea', false, 'served', 'active', 'served', 'locked'),
  'AC-5 consecutive edge from phone 2 (preparing → served) → ok (never a skipped edge)');
select is(pg_temp.a35('S', 204, 'o35:N2:tea', 'queued'),
  pg_temp.sc35('o35:N2:tea', 'served', 'active'),
  'AC-4/AC-5 stale expected state (queued, now served) → state_changed {currentState served, tokenNo, visitStatus active}');
select is(pg_temp.a35('S', 205, 'o35:N2:shake', 'queued'),
  pg_temp.sc35('o35:N2:shake', 'locked', 'active'),
  'AC-2/AC-4 shake still locked (tea not completed), expected queued → state_changed {currentState locked}; a shake never leaves locked this way');
select is(pg_temp.row35('v35:N2') || ' ' || pg_temp.idem35('S', array[201, 204, 205]) || ' '
          || pg_temp.idem35('CA', array[202, 203]),
  'tea=served shake=locked visit=active/null ended=null audit=2 rows=3 actions=order.advance rows=2 actions=order.advance',
  'AC-4/AC-5 audit rows = transitions (2); noop and state_changed write no audit row; all 5 responses stored');
select is(pg_temp.a35('S', 204, 'o35:N2:tea', 'queued'), pg_temp.sc35('o35:N2:tea', 'served', 'active'),
  'AC-4 replay (same key, same hash) of the state_changed → the identical response');
select is(pg_temp.a35('CA', 202, 'o35:N2:tea', 'queued'),
  pg_temp.exp35('o35:N2:tea', true, 'preparing', 'active', 'preparing', 'locked'),
  'AC-4 replay of the noop → the identical (stored) response, though the tea has moved on since');
select is(
  format('noop=%s state_changed=%s',
         coalesce((pg_temp.stored35('CA', 202) = pg_temp.exp35('o35:N2:tea', true, 'preparing', 'active', 'preparing', 'locked'))::text, 'null'),
         coalesce((pg_temp.stored35('S', 204) = pg_temp.sc35('o35:N2:tea', 'served', 'active'))::text, 'null')),
  'noop=true state_changed=true',
  'AC-4 the noop and the state_changed are stored as their key''s response');
-- visit not active: completed (N1's first visit), staff_cancelled (v5:XA2@A:r), day_closed (v4:SM@A)
select is(pg_temp.a35('S', 206, 'o35:N1:tea', 'served'), pg_temp.vna35('completed', 'served'),
  'AC-4 completed visit → visit_not_active {visitStatus completed, endReason served} (checked before the noop)');
select is(pg_temp.a35('S', 207, 'o5:XA2@A:r:shake', 'queued'), pg_temp.vna35('cancelled', 'staff_cancelled'),
  'AC-4 staff-cancelled visit → visit_not_active {visitStatus cancelled, endReason staff_cancelled}');
select is(pg_temp.a35('CA', 208, 'o4:SM@A:tea', 'queued'), pg_temp.vna35('cancelled', 'day_closed'),
  'AC-4 day-closed visit → visit_not_active {visitStatus cancelled, endReason day_closed}');
select is(pg_temp.a35('S', 206, 'o35:N1:tea', 'served'), pg_temp.vna35('completed', 'served'),
  'AC-4 replay of visit_not_active → the identical response');
select is(pg_temp.row35('v35:N1') || ' | ' || pg_temp.row35('v5:XA2@A:r') || ' | ' || pg_temp.row35('v4:SM@A') || ' | '
          || pg_temp.idem35('S', array[206, 207]) || ' ' || pg_temp.idem35('CA', array[208]),
  'tea=completed shake=served visit=completed/served ended=now audit=5 | '
  'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ended=now audit=0 | '
  'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now audit=0 | '
  'rows=2 actions=order.advance rows=1 actions=order.advance',
  'AC-4 visit_not_active: nothing written (no state, no audit row); only the idempotency rows added');
select is(pg_temp.stored35('CA', 208), pg_temp.vna35('cancelled', 'day_closed'),
  'AC-4 visit_not_active is stored as the key''s response');

-- =================================================================================================================
-- S6 AC-6 idempotent (4): N3, same key + same body ×5 sequential; same key + other body
-- =================================================================================================================
create function pg_temp.five35() returns jsonb language plpgsql as $$
declare v jsonb := '[]'::jsonb;
begin
  for i in 1 .. 5 loop
    v := v || jsonb_build_array(pg_temp.a35('S', 301, 'o35:N3:tea', 'queued'));
  end loop;
  return (select jsonb_agg(distinct x) from jsonb_array_elements(v) x);
end $$;
select is(pg_temp.five35(),
  jsonb_build_array(pg_temp.exp35('o35:N3:tea', false, 'preparing', 'active', 'preparing', 'locked')),
  'AC-6 same key + same body ×5 (sequential) → 5 identical responses = the first ok (noop:false)');
select is(pg_temp.row35('v35:N3') || ' ' || pg_temp.idem35('S', array[301]),
  'tea=preparing shake=locked visit=active/null ended=null audit=1 rows=1 actions=order.advance',
  'AC-6 ×5: 1 transition, 1 audit row, 1 idempotency row');
select is(pg_temp.adv(pg_temp.fx('S'), pg_temp.k35(301), pg_temp.h35(302), pg_temp.fx('o35:N3:tea'), 'preparing'),
  pg_temp.err35('idempotency_conflict'),
  'AC-6 same key + other body (other hash) → idempotency_conflict');
select is(pg_temp.row35('v35:N3') || ' ' || pg_temp.idem35('S', array[301]),
  'tea=preparing shake=locked visit=active/null ended=null audit=1 rows=1 actions=order.advance',
  'AC-6 idempotency_conflict: nothing written (tea still preparing, still 1 audit row, 1 idempotency row)');

-- =================================================================================================================
-- S7 AC-7 staff act on their own visit (2): SM (staff@A + member@A), own visit v5:SM@A:now, shake queued
-- =================================================================================================================
select is(pg_temp.a35('SM', 401, 'o5:SM@A:now:shake', 'queued'),
  pg_temp.exp35('o5:SM@A:now:shake', false, 'preparing', 'active', 'completed', 'preparing'),
  'AC-7 SM advances the shake of their own visit (queued → preparing) → ok');
select is(pg_temp.au35('o5:SM@A:now:shake', 401),
  pg_temp.aux35('SM', 'staff', 'o5:SM@A:now:shake', 'A', 'queued', 'preparing', false, false),
  'AC-7 own visit: 1 order.advanced row, actor SM as staff');

-- =================================================================================================================
-- S8 AC-8 member_complete_tea (20)
-- =================================================================================================================
-- N4's tea to served by staff (setup, asserted)
select is(
  format('%s %s', pg_temp.a35('S', 501, 'o35:N4:tea', 'queued') ->> 'state',
                  pg_temp.a35('S', 502, 'o35:N4:tea', 'preparing') ->> 'state'),
  'preparing served',
  'AC-8 setup: S walks N4''s tea queued → preparing → served');
select is(pg_temp.d35('N4', 503, 'v35:N4'),
  pg_temp.exp35('o35:N4:tea', false, 'completed', 'active', 'completed', 'queued'),
  'AC-8 N4 tea_done on own visit (tea served) → the AC-1 shape for the tea: state completed, shakeState queued');
select is(pg_temp.ts35('o35:N4:tea') || ' | ' || pg_temp.ts35('o35:N4:shake') || ' | ' || pg_temp.row35('v35:N4'),
  'state=completed queued_at=now preparing_at=now served_at=now completed_at=now cancelled_at=null changed=now queued_eq_changed=true | '
  'state=queued queued_at=now preparing_at=null served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true | '
  'tea=completed shake=queued visit=active/null ended=null audit=3',
  'AC-2/AC-8 tea completed_at = now(); the shake unlocked in the same call (queued_at = state_changed_at = now())');
select is(pg_temp.au35('o35:N4:tea', 503),
  pg_temp.aux35('N4', 'self', 'o35:N4:tea', 'A', 'served', 'completed', true, false),
  'AC-8/AC-21 audit: 1 order.advanced row, actor N4, actor_role self, object the tea order, shake_unlocked true');
select is(pg_temp.d35('N4', 504, 'v35:N4'),
  pg_temp.exp35('o35:N4:tea', true, 'completed', 'active', 'completed', 'queued'),
  'AC-8 tea already completed → noop:true with the current values');
select is(pg_temp.row35('v35:N4') || ' ' || pg_temp.idem35('N4', array[503, 504]),
  'tea=completed shake=queued visit=active/null ended=null audit=3 rows=2 actions=order.tea_done',
  'AC-8 noop: no audit row; both responses stored under action order.tea_done');
select is(pg_temp.d35('N4', 503, 'v35:N4'),
  pg_temp.exp35('o35:N4:tea', false, 'completed', 'active', 'completed', 'queued'),
  'AC-6 tea_done replay (same key, same hash) → the identical response');
select is(pg_temp.done(pg_temp.fx('N4'), pg_temp.k35(503), pg_temp.h35(599), pg_temp.fx('v35:N4')),
  pg_temp.err35('idempotency_conflict'),
  'AC-6 tea_done same key + other body → idempotency_conflict');
select is(pg_temp.d35('XA2', 505, 'v5:XA2@A:now'), pg_temp.sc35('o5:XA2@A:now:tea', 'preparing', 'active'),
  'AC-8 tea preparing → state_changed {currentState preparing, tokenNo, visitStatus active}');
select is(pg_temp.d35('XA', 506, 'v5:XA@A:y'), pg_temp.sc35('o5:XA@A:y:tea', 'queued', 'active'),
  'AC-8 tea queued → state_changed {currentState queued}');
select is(pg_temp.d35('M', 507, 'v35:N4'), pg_temp.err35('not_found'),
  'AC-8 M on another member''s visit → not_found');
select is(pg_temp.d35('M', 508, 'x:unknown'), pg_temp.err35('not_found'),
  'AC-8 unknown visit → not_found');
select is(pg_temp.d35('S', 509, 'v35:N2'), pg_temp.err35('not_found'),
  'AC-8 staff S calling tea_done on a member''s visit → not_found (tea_done is only for the visit''s own member)');
select is(pg_temp.d35('T', 512, 'v4:T@A'), pg_temp.err35('pin_change_required'),
  'AC-8 T (PIN change pending) on own visit → pin_change_required');
select is(pg_temp.row35('v35:N4') || ' | ' || pg_temp.row35('v35:N2') || ' | ' || pg_temp.row35('v4:T@A') || ' | '
          || pg_temp.idem35('M', array[507, 508]) || ' ' || pg_temp.idem35('S', array[509]) || ' '
          || pg_temp.idem35('T', array[512]),
  'tea=completed shake=queued visit=active/null ended=null audit=3 | '
  'tea=served shake=locked visit=active/null ended=null audit=2 | '
  'tea=queued shake=locked visit=active/null ended=null audit=0 | '
  'rows=0 actions=none rows=0 actions=none rows=0 actions=none',
  'AC-8 not_found / pin_change_required: nothing written, nothing stored');
select is(pg_temp.d35('N1', 510, 'v35:N1'), pg_temp.vna35('completed', 'served'),
  'AC-8 visit not active (N1''s completed first visit) → visit_not_active {completed, served}');
select is(pg_temp.d35('MC', 511, 'v5:MC@C:now'), pg_temp.err35('center_inactive'),
  'AC-8 MC on own active visit at inactive C → center_inactive');
select is(pg_temp.row35('v5:MC@C:now') || ' ' || pg_temp.idem35('MC', array[511]) || ' '
          || coalesce((pg_temp.stored35('MC', 511) = pg_temp.err35('center_inactive'))::text, 'null'),
  'tea=queued shake=locked visit=active/null ended=null audit=0 rows=1 actions=order.tea_done true',
  'AC-8 center_inactive: nothing written; stored after the claim');
-- paused membership: M2's visit (v4:M2@A) has its tea walked to served as the owner first
create function pg_temp.walk_m2() returns void language plpgsql as $$
declare v_tea uuid := pg_temp.fx('o4:M2@A:tea');
begin
  perform set_config('role', 'none', true);
  update public.orders set state = 'preparing' where id = v_tea;
  update public.orders set state = 'served' where id = v_tea;
end $$;
select pg_temp.walk_m2();
select is(pg_temp.d35('M2', 513, 'v4:M2@A'),
  pg_temp.exp35('o4:M2@A:tea', false, 'completed', 'active', 'completed', 'queued'),
  'AC-8 M2 (membership paused) tea_done on own visit (tea served) → ok');
select is(pg_temp.row35('v4:M2@A') || ' '
          || (select status::text from public.center_memberships where id = pg_temp.fx('m:M2@A')),
  'tea=completed shake=queued visit=active/null ended=null audit=1 paused',
  'AC-8 paused: tea completed, shake unlocked, 1 audit row; the membership stays paused');

-- =================================================================================================================
-- S9 AC-21 over every order.advanced row of this file (4)
-- =================================================================================================================
select is(
  (select format('rows=%s before_keys=%s after_keys=%s', count(*), string_agg(distinct kb.ks, ';'), string_agg(distinct ka.ks, ';'))
     from public.audit_events a
     left join lateral (select string_agg(k, ',' order by k collate "C") as ks from jsonb_object_keys(a.before) k) kb on true
     left join lateral (select string_agg(k, ',' order by k collate "C") as ks from jsonb_object_keys(a.after) k) ka on true
    where a.action = 'order.advanced'),
  'rows=13 before_keys=state after_keys=kind,shake_unlocked,state,token_no,visit_completed,visit_id',
  'AC-21 all 13 order.advanced rows: before key set exactly {state}; after key set exactly {kind, shake_unlocked, state, token_no, visit_completed, visit_id}');
select is(
  (select count(*)::int from public.audit_events a
    where a.action = 'order.advanced'
      and (coalesce(a.before::text, '') || coalesce(a.after::text, '') || coalesce(a.reason, '')) ~* '(iso4|ginger|lemon|warm|vanilla|desk|q35|\+91)'),
  0,
  'AC-21/D-23 no order.advanced row carries menu label or code text, a name or a phone');
select is(
  (select format('audit=%s transitions=%s',
                 (select count(*) from public.audit_events where action = 'order.advanced'),
                 (select count(*) from public.idempotency_keys
                   where action in ('order.advance', 'order.tea_done') and response ->> 'ok' = 'true'
                     and response ->> 'noop' = 'false'))),
  'audit=13 transitions=13',
  'AC-5/AC-21 audit rows = transitions: 13 order.advanced rows = 13 stored non-noop accepts (noops and refusals write none)');
select is(
  (select format('roles=%s types=%s reasons_null=%s requests_set=%s centers_match=%s objects_are_orders=%s',
                 string_agg(distinct a.actor_role, ',' order by a.actor_role), string_agg(distinct a.object_type, ','),
                 bool_and(a.reason is null)::text, bool_and(a.request_id is not null)::text,
                 bool_and(a.center_id = o.center_id)::text, bool_and(o.id is not null)::text)
     from public.audit_events a left join public.orders o on o.id = a.object_id
    where a.action = 'order.advanced'),
  'roles=center_admin,self,staff types=order reasons_null=true requests_set=true centers_match=true objects_are_orders=true',
  'AC-21 every order.advanced row: actor_role staff | center_admin | self, object_type order (an order id), center_id = the order''s center, reason null, request_id set');

select * from finish();
rollback;
