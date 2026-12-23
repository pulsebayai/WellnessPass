-- 05 step A8 (M2): public.queue_advance_order and public.member_complete_tea (part 1 of 0035; part 2 = A9 cancel /
-- refund + D-11 + the tea_done order case, at the end of the file with its own header). Spec: Data model → "M2 functions" (signatures, steps (0)–(7), lock order), API → "Error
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
-- 11 A5 (E-4, owner 21 Dec 18:59; spec M2 Part 5 queue_advance_order new body + new queue_start_order, AC-6..AC-15,
-- U-6): `queued` leaves only through public.queue_start_order (pg_temp.s35, idempotency action order.start); step =
-- queue_advance_order with preparing → ready → served (owner only; not_owner stored) and tea served → completed (any
-- staff); expectedState queued → invalid_transition (not stored); responses gain ownerId (open states only, else null);
-- order.advanced after gains owner_id (member tea_done unchanged). FIFO per centre/kind (SM@A:now's older shake is
-- started before N1's; part 2 checks P2–P4 in first) and one open token per person (S2, a second staff member at A, is
-- added for part 2). Plan 213 → 230.
-- Red before 11-A5 (CI db): every start line ({"raised":"42883", … queue_start_order … does not exist}) and the lines
-- after it (nothing moved, audit 0), every step from preparing (10's body answers served, not ready; no ownerId),
-- the not_owner / owner-noop lines, the expectedState queued lines (10 answers ok/noop, not invalid_transition), the
-- owner_id audit lines and the S9 aggregates; part 2's walk (setup guard) and the audit counts that follow it.
begin;
create extension if not exists pgtap with schema extensions;
select plan(230);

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

-- 11 A5: public.queue_start_order(p_actor, p_request_id, p_request_hash, p_order_id) through call35 (42883 → not-ok)
create function pg_temp.start(p_actor uuid, p_key uuid, p_hash text, p_order uuid) returns jsonb language sql as $$
  select pg_temp.call35(format('select public.queue_start_order(%L::uuid, %L::uuid, %L::text, %L::uuid)',
                               p_actor, p_key, p_hash, p_order)) $$;
create function pg_temp.s35(p_actor text, p_n int, p_order text) returns jsonb language sql as $$
  select pg_temp.start(pg_temp.fx(p_actor), pg_temp.k35(p_n), pg_temp.h35(p_n), pg_temp.fx(p_order)) $$;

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
-- 11 A5: expected ok / noop of start and step = exp35 + ownerId (the order's owner while preparing/ready, else null)
create function pg_temp.exp35o(p_order text, p_noop boolean, p_state text, p_visit_status text, p_tea text,
                               p_shake text, p_owner text) returns jsonb language sql as $$
  select pg_temp.exp35(p_order, p_noop, p_state, p_visit_status, p_tea, p_shake)
         || jsonb_build_object('ownerId', case when p_owner is null then null else pg_temp.fx(p_owner) end) $$;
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

-- 11 A5 (U-6): the expected audit text of a start/step: aux35 with after.owner_id = p_owner (label)
create function pg_temp.aux35o(p_actor text, p_role text, p_order text, p_center text, p_before text, p_after text,
                               p_unlocked boolean, p_completed boolean, p_owner text) returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_order); r record;
begin
  perform set_config('role', 'none', true);
  select o.kind::text as kind, o.visit_id, v.token_no into r
    from public.orders o join public.visits v on v.id = o.visit_id where o.id = v_id;
  return format('n=1 actor=%s role=%s type=order center=%s reason=null before=%s after=%s',
                p_actor, p_role, p_center, jsonb_build_object('state', p_before)::text,
                jsonb_build_object('state', p_after, 'kind', r.kind, 'visit_id', r.visit_id, 'token_no', r.token_no,
                                   'owner_id', pg_temp.fx(p_owner), 'shake_unlocked', p_unlocked,
                                   'visit_completed', p_completed)::text);
end $$;
-- 11 A5: an order's ready_at and owner (as the owner): 'ready_at=<tsn> owner=<label|-> since=<tsn>'
create function pg_temp.ow35(p_order text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  select format('ready_at=%s owner=%s since=%s', pg_temp.tsn(o.ready_at),
                case when o.owner_id is null then '-' else pg_temp.lbl(o.owner_id) end, pg_temp.tsn(o.owner_since))
    into v from public.orders o where o.id = pg_temp.fx(p_order);
  return coalesce(v, '<no order>');
end $$;

-- idempotency rows of one actor + keys (as the owner): count, actions, hash match, stored response
create function pg_temp.idem35(p_actor text, p_ns int[]) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  select format('rows=%s actions=%s', count(*), coalesce(string_agg(distinct i.action, ',' order by i.action), 'none'))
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
                (select count(*) from public.idempotency_keys where action in ('order.start', 'order.advance', 'order.tea_done')))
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
-- non-edges (AC-1; 11 AC-14: queued is no step edge for either kind): tea completed / cancelled / locked / queued;
-- shake locked / served / completed / cancelled / queued
select is(pg_temp.a35('S', 30 + i, o, e), pg_temp.err35('invalid_transition'),
          format('(3) S, %s with expectedState %s (not a staff edge) → invalid_transition', o, e))
  from (values (1, 'o35:N1:tea', 'completed'), (2, 'o35:N1:tea', 'cancelled'), (3, 'o35:N1:tea', 'locked'),
               (4, 'o35:N1:shake', 'locked'), (5, 'o35:N1:shake', 'served'), (6, 'o35:N1:shake', 'completed'),
               (7, 'o35:N1:shake', 'cancelled'), (8, 'o35:N1:tea', 'queued'),
               (9, 'o35:N1:shake', 'queued')) as x(i, o, e)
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
-- S4 AC-1 + AC-2 + AC-3 (11 A5: start + step through ready, owner-only steps; staff Tea done by anyone; FIFO): N1
-- walked by S (tea start/ready/served), CA (Tea done; the shake after SM's older shake) (25)
-- =================================================================================================================
-- tea queued → preparing (S, queue_start_order: the only way out of queued)
select is(pg_temp.s35('S', 101, 'o35:N1:tea'),
  pg_temp.exp35o('o35:N1:tea', false, 'preparing', 'active', 'preparing', 'locked', 'S'),
  '11 AC-6 S starts N1''s tea (FIFO-first): {ok, noop:false, orderId, kind tea, state preparing, visitId, visitStatus active, tokenNo, teaState preparing, shakeState locked, ownerId S}');
select is(pg_temp.ts35('o35:N1:tea') || ' ' || pg_temp.ow35('o35:N1:tea') || ' | ' || pg_temp.row35('v35:N1'),
  'state=preparing queued_at=now preparing_at=now served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true ready_at=null owner=S since=now | '
  'tea=preparing shake=locked visit=active/null ended=null audit=1',
  '11 AC-6 tea preparing: preparing_at = state_changed_at = now(); owner S, owner_since now(); shake still locked; 1 order.advanced row');
select is(pg_temp.au35('o35:N1:tea', 101),
  pg_temp.aux35o('S', 'staff', 'o35:N1:tea', 'A', 'queued', 'preparing', false, false, 'S'),
  '11 AC-6/AC-21 audit: 1 order.advanced row (actor S, staff, before {state queued}, after {state preparing, kind, visit_id, token_no, owner_id S, shake_unlocked false, visit_completed false})');
-- tea preparing → ready (S, the owner)
select is(pg_temp.a35('S', 102, 'o35:N1:tea', 'preparing'),
  pg_temp.exp35o('o35:N1:tea', false, 'ready', 'active', 'ready', 'locked', 'S'),
  '11 AC-12 S (owner) tea preparing → ready: response state ready, teaState ready, ownerId S');
select is(pg_temp.ts35('o35:N1:tea') || ' ' || pg_temp.ow35('o35:N1:tea') || ' | ' || pg_temp.row35('v35:N1'),
  'state=ready queued_at=now preparing_at=now served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true ready_at=now owner=S since=now | '
  'tea=ready shake=locked visit=active/null ended=null audit=2',
  '11 AC-2 tea ready: ready_at = state_changed_at = now(); owner kept; 2 order.advanced rows');
select is(pg_temp.au35('o35:N1:tea', 102),
  pg_temp.aux35o('S', 'staff', 'o35:N1:tea', 'A', 'preparing', 'ready', false, false, 'S'),
  '11 AC-21/U-6 audit: preparing → ready, after.owner_id S');
-- tea ready → served (S, the owner)
select is(pg_temp.a35('S', 103, 'o35:N1:tea', 'ready'),
  pg_temp.exp35o('o35:N1:tea', false, 'served', 'active', 'served', 'locked', null),
  '11 AC-12 S (owner) tea ready → served: teaState served, shake locked (Post-serve), ownerId null (served is not open)');
select is(pg_temp.ts35('o35:N1:tea') || ' ' || pg_temp.ow35('o35:N1:tea') || ' | ' || pg_temp.row35('v35:N1'),
  'state=served queued_at=now preparing_at=now served_at=now completed_at=null cancelled_at=null changed=now queued_eq_changed=true ready_at=now owner=S since=now | '
  'tea=served shake=locked visit=active/null ended=null audit=3',
  'AC-1 tea served: served_at = state_changed_at = now(); the owner stays on the row as history; shake still locked; 3 order.advanced rows');
select is(pg_temp.au35('o35:N1:tea', 103),
  pg_temp.aux35o('S', 'staff', 'o35:N1:tea', 'A', 'ready', 'served', false, false, 'S'),
  '11 AC-21/U-6 audit: ready → served, after.owner_id S');
-- tea served → completed (CA: staff Tea done by any staff/centre admin, 11 AC-13): AC-2 the shake unlocks
select is(pg_temp.a35('CA', 104, 'o35:N1:tea', 'served'),
  pg_temp.exp35o('o35:N1:tea', false, 'completed', 'active', 'completed', 'queued', null),
  '11 AC-13 CA (not the owner) tea served → completed: teaState completed, shakeState queued, ownerId null');
select is(pg_temp.ts35('o35:N1:tea') || ' | ' || pg_temp.ts35('o35:N1:shake') || ' ' || pg_temp.ow35('o35:N1:shake') || ' | ' || pg_temp.row35('v35:N1'),
  'state=completed queued_at=now preparing_at=now served_at=now completed_at=now cancelled_at=null changed=now queued_eq_changed=true | '
  'state=queued queued_at=now preparing_at=null served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true ready_at=null owner=- since=null | '
  'tea=completed shake=queued visit=active/null ended=null audit=4',
  'AC-2 tea completed_at = now(); shake locked → queued with queued_at = state_changed_at = now(), no owner; 4 order.advanced rows');
select is(pg_temp.au35('o35:N1:tea', 104),
  pg_temp.aux35o('CA', 'center_admin', 'o35:N1:tea', 'A', 'served', 'completed', true, false, 'S'),
  '11 AC-13/U-6 audit: actor CA (center_admin), after.owner_id = the historical owner S, shake_unlocked true');
-- shake: SM@A:now's shake (token 2, queued) is older than N1's (11 AC-7: FIFO per centre and kind)
select is(pg_temp.s35('CA', 105, 'o35:N1:shake'),
  jsonb_build_object('ok', false, 'code', 'not_next', 'tokenNo', (select token_no from public.visits where id = pg_temp.fx('v5:SM@A:now'))),
  '11 AC-7 CA starts N1''s shake while SM''s older shake is queued → not_next {tokenNo of SM''s visit}');
select is(pg_temp.s35('SM', 401, 'o5:SM@A:now:shake'),
  pg_temp.exp35o('o5:SM@A:now:shake', false, 'preparing', 'active', 'completed', 'preparing', 'SM'),
  'AC-7 (05) / 11 AC-6 SM starts the shake of their own visit (FIFO-first) → ok, ownerId SM');
select is(pg_temp.au35('o5:SM@A:now:shake', 401),
  pg_temp.aux35o('SM', 'staff', 'o5:SM@A:now:shake', 'A', 'queued', 'preparing', false, false, 'SM'),
  'AC-7 own visit: 1 order.advanced row, actor SM as staff, after.owner_id SM');
-- shake queued → preparing (CA), now FIFO-first
select is(pg_temp.s35('CA', 106, 'o35:N1:shake'),
  pg_temp.exp35o('o35:N1:shake', false, 'preparing', 'active', 'completed', 'preparing', 'CA'),
  '11 AC-6 CA starts N1''s shake: kind shake, state preparing, ownerId CA');
select is(pg_temp.ts35('o35:N1:shake') || ' ' || pg_temp.ow35('o35:N1:shake') || ' | ' || pg_temp.row35('v35:N1'),
  'state=preparing queued_at=now preparing_at=now served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true ready_at=null owner=CA since=now | '
  'tea=completed shake=preparing visit=active/null ended=null audit=5',
  'AC-1 shake preparing: preparing_at = state_changed_at = now(); owner CA; 5 order.advanced rows (the not_next wrote none)');
select is(pg_temp.au35('o35:N1:shake', 106),
  pg_temp.aux35o('CA', 'center_admin', 'o35:N1:shake', 'A', 'queued', 'preparing', false, false, 'CA'),
  '11 AC-21 audit: shake queued → preparing, actor_role center_admin, after.owner_id CA');
-- shake preparing → ready (CA)
select is(pg_temp.a35('CA', 107, 'o35:N1:shake', 'preparing'),
  pg_temp.exp35o('o35:N1:shake', false, 'ready', 'active', 'completed', 'ready', 'CA'),
  '11 AC-12 CA (owner) shake preparing → ready');
select is(pg_temp.ts35('o35:N1:shake') || ' ' || pg_temp.ow35('o35:N1:shake') || ' | ' || pg_temp.row35('v35:N1'),
  'state=ready queued_at=now preparing_at=now served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true ready_at=now owner=CA since=now | '
  'tea=completed shake=ready visit=active/null ended=null audit=6',
  '11 AC-2 shake ready_at = now(); 6 order.advanced rows');
select is(pg_temp.au35('o35:N1:shake', 107),
  pg_temp.aux35o('CA', 'center_admin', 'o35:N1:shake', 'A', 'preparing', 'ready', false, false, 'CA'),
  '11 AC-21 audit: shake preparing → ready');
-- shake ready → served (CA): AC-3 the visit completes in the same transaction
select is(pg_temp.a35('CA', 108, 'o35:N1:shake', 'ready'),
  pg_temp.exp35o('o35:N1:shake', false, 'served', 'completed', 'completed', 'served', null),
  'AC-1/AC-3 CA shake ready → served: visitStatus completed, ownerId null');
select is(pg_temp.ts35('o35:N1:shake') || ' ' || pg_temp.ow35('o35:N1:shake') || ' | ' || pg_temp.row35('v35:N1'),
  'state=served queued_at=now preparing_at=now served_at=now completed_at=null cancelled_at=null changed=now queued_eq_changed=true ready_at=now owner=CA since=now | '
  'tea=completed shake=served visit=completed/served ended=now audit=7',
  'AC-3 shake served_at = now(); visit completed, end_reason served, ended_at = now(); 7 order.advanced rows (one per edge)');
select is(pg_temp.au35('o35:N1:shake', 108),
  pg_temp.aux35o('CA', 'center_admin', 'o35:N1:shake', 'A', 'ready', 'served', false, true, 'CA'),
  'AC-21 audit: shake → served has after.visit_completed true and after.owner_id CA');
-- stored (1)
select is(pg_temp.idem35('S', array[101, 102, 103]) || ' ' || pg_temp.idem35('CA', array[104, 105, 106, 107, 108]) || ' '
          || coalesce((pg_temp.stored35('CA', 108) = pg_temp.exp35o('o35:N1:shake', false, 'served', 'completed', 'completed', 'served', null))::text, 'null') || ' '
          || coalesce((pg_temp.stored35('CA', 105) = jsonb_build_object('ok', false, 'code', 'not_next', 'tokenNo', (select token_no from public.visits where id = pg_temp.fx('v5:SM@A:now'))))::text, 'null'),
  'rows=3 actions=order.advance,order.start rows=5 actions=order.advance,order.start true true',
  'AC-6 each accept stored under order.start (start) / order.advance (step) with its hash; the stored response = the returned one; not_next stored');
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
-- S5 AC-4 compare-and-set + AC-5 sequential halves + 11 AC-11/AC-12 owner rules (20): N2 (tea queued, shake locked)
-- =================================================================================================================
select is(pg_temp.s35('S', 201, 'o35:N2:tea'),
  pg_temp.exp35o('o35:N2:tea', false, 'preparing', 'active', 'preparing', 'locked', 'S'),
  '11 AC-6 phone 1 (S) starts N2''s tea → ok, owner S');
select is(pg_temp.s35('CA', 202, 'o35:N2:tea'),
  pg_temp.sc35('o35:N2:tea', 'preparing', 'active'),
  '11 AC-11 phone 2 (CA, other key) starts the same token, owned by S → state_changed {currentState preparing}');
select is(pg_temp.s35('S', 203, 'o35:N2:tea'),
  pg_temp.exp35o('o35:N2:tea', true, 'preparing', 'active', 'preparing', 'locked', 'S'),
  '11 AC-11 the owner (S) re-sends start with a new key → noop:true with the current values');
select is(pg_temp.a35('CA', 204, 'o35:N2:tea', 'preparing'),
  jsonb_build_object('ok', false, 'code', 'not_owner', 'tokenNo', (select token_no from public.visits where id = pg_temp.fx('v35:N2'))),
  '11 AC-12 CA (not the owner) steps preparing → not_owner {tokenNo}');
select is(pg_temp.a35('S', 205, 'o35:N2:tea', 'preparing'),
  pg_temp.exp35o('o35:N2:tea', false, 'ready', 'active', 'ready', 'locked', 'S'),
  'AC-5 the owner steps preparing → ready → ok (never a skipped edge)');
select is(pg_temp.a35('CA', 206, 'o35:N2:tea', 'preparing'),
  pg_temp.exp35o('o35:N2:tea', true, 'ready', 'active', 'ready', 'locked', 'S'),
  'AC-4/AC-5 CA sends the same (order, preparing) after it moved: target already reached → noop:true (a noop needs no owner)');
select is(pg_temp.a35('S', 207, 'o35:N2:tea', 'ready'),
  pg_temp.exp35o('o35:N2:tea', false, 'served', 'active', 'served', 'locked', null),
  'AC-5 consecutive edge (ready → served) by the owner → ok');
select is(pg_temp.a35('S', 208, 'o35:N2:tea', 'preparing'),
  pg_temp.sc35('o35:N2:tea', 'served', 'active'),
  'AC-4/AC-5 stale expected state (preparing, now served) → state_changed {currentState served, tokenNo, visitStatus active}');
select is(pg_temp.s35('S', 209, 'o35:N2:shake'),
  pg_temp.sc35('o35:N2:shake', 'locked', 'active'),
  'AC-2/11 AC-6 start of a still-locked shake (tea not completed) → state_changed {currentState locked}; a shake never leaves locked this way');
select is(pg_temp.row35('v35:N2') || ' ' || pg_temp.idem35('S', array[201, 203, 205, 207, 208, 209]) || ' '
          || pg_temp.idem35('CA', array[202, 204, 206]),
  'tea=served shake=locked visit=active/null ended=null audit=3 rows=6 actions=order.advance,order.start rows=3 actions=order.advance,order.start',
  'AC-4/AC-5 audit rows = transitions (3); noop, state_changed and not_owner write no audit row; all 9 responses stored');
select is(pg_temp.a35('S', 208, 'o35:N2:tea', 'preparing'), pg_temp.sc35('o35:N2:tea', 'served', 'active'),
  'AC-4 replay (same key, same hash) of the state_changed → the identical response');
select is(pg_temp.s35('S', 203, 'o35:N2:tea'),
  pg_temp.exp35o('o35:N2:tea', true, 'preparing', 'active', 'preparing', 'locked', 'S'),
  'AC-4 replay of the start noop → the identical (stored) response, though the tea has moved on since');
select is(
  format('noop=%s not_owner=%s state_changed=%s',
         coalesce((pg_temp.stored35('CA', 206) = pg_temp.exp35o('o35:N2:tea', true, 'ready', 'active', 'ready', 'locked', 'S'))::text, 'null'),
         coalesce((pg_temp.stored35('CA', 204) = jsonb_build_object('ok', false, 'code', 'not_owner', 'tokenNo', (select token_no from public.visits where id = pg_temp.fx('v35:N2'))))::text, 'null'),
         coalesce((pg_temp.stored35('CA', 202) = pg_temp.sc35('o35:N2:tea', 'preparing', 'active'))::text, 'null')),
  'noop=true not_owner=true state_changed=true',
  'AC-4/11 AC-12 the noop, the not_owner and the start state_changed are stored as their key''s response');
-- visit not active: completed (N1's first visit), staff_cancelled (v5:XA2@A:r), day_closed (v4:SM@A)
select is(pg_temp.a35('S', 210, 'o35:N1:tea', 'served'), pg_temp.vna35('completed', 'served'),
  'AC-4 completed visit → visit_not_active {visitStatus completed, endReason served} (checked before the noop)');
select is(pg_temp.s35('S', 211, 'o5:XA2@A:r:shake'), pg_temp.vna35('cancelled', 'staff_cancelled'),
  'AC-4/11 AC-6 start on a staff-cancelled visit → visit_not_active {visitStatus cancelled, endReason staff_cancelled}');
select is(pg_temp.a35('CA', 212, 'o4:SM@A:tea', 'preparing'), pg_temp.vna35('cancelled', 'day_closed'),
  'AC-4 day-closed visit → visit_not_active {visitStatus cancelled, endReason day_closed}');
select is(pg_temp.a35('S', 210, 'o35:N1:tea', 'served'), pg_temp.vna35('completed', 'served'),
  'AC-4 replay of visit_not_active → the identical response');
select is(pg_temp.row35('v35:N1') || ' | ' || pg_temp.row35('v5:XA2@A:r') || ' | ' || pg_temp.row35('v4:SM@A') || ' | '
          || pg_temp.idem35('S', array[210, 211]) || ' ' || pg_temp.idem35('CA', array[212]),
  'tea=completed shake=served visit=completed/served ended=now audit=7 | '
  'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ended=now audit=0 | '
  'tea=cancelled shake=cancelled visit=cancelled/day_closed ended=now audit=0 | '
  'rows=2 actions=order.advance,order.start rows=1 actions=order.advance',
  'AC-4 visit_not_active: nothing written (no state, no audit row); only the idempotency rows added');
select is(pg_temp.stored35('CA', 212), pg_temp.vna35('cancelled', 'day_closed'),
  'AC-4 visit_not_active is stored as the key''s response');
select is(pg_temp.a35('S', 213, 'o35:N3:tea', 'queued'), pg_temp.err35('invalid_transition'),
  '11 AC-14 step with expectedState queued (direct SQL) → invalid_transition (the only way out of queued is start)');
select is(pg_temp.row35('v35:N3') || ' ' || pg_temp.idem35('S', array[213]),
  'tea=queued shake=locked visit=active/null ended=null audit=0 rows=0 actions=none',
  '11 AC-14 invalid_transition: nothing written, not stored');

-- =================================================================================================================
-- S6 AC-6 idempotent (4): N3, start with the same key + same body ×5 sequential; same key + other body
-- =================================================================================================================
create function pg_temp.five35() returns jsonb language plpgsql as $$
declare v jsonb := '[]'::jsonb;
begin
  for i in 1 .. 5 loop
    v := v || jsonb_build_array(pg_temp.s35('S', 301, 'o35:N3:tea'));
  end loop;
  return (select jsonb_agg(distinct x) from jsonb_array_elements(v) x);
end $$;
select is(pg_temp.five35(),
  jsonb_build_array(pg_temp.exp35o('o35:N3:tea', false, 'preparing', 'active', 'preparing', 'locked', 'S')),
  'AC-6/11 AC-23 start with the same key + same body ×5 (sequential) → 5 identical responses = the first ok (noop:false)');
select is(pg_temp.row35('v35:N3') || ' ' || pg_temp.idem35('S', array[301]),
  'tea=preparing shake=locked visit=active/null ended=null audit=1 rows=1 actions=order.start',
  'AC-6 ×5: 1 transition, 1 audit row, 1 idempotency row');
select is(pg_temp.start(pg_temp.fx('S'), pg_temp.k35(301), pg_temp.h35(302), pg_temp.fx('o35:N3:tea')),
  pg_temp.err35('idempotency_conflict'),
  'AC-6 same key + other body (other hash) → idempotency_conflict');
select is(pg_temp.row35('v35:N3') || ' ' || pg_temp.idem35('S', array[301]),
  'tea=preparing shake=locked visit=active/null ended=null audit=1 rows=1 actions=order.start',
  'AC-6 idempotency_conflict: nothing written (tea still preparing, still 1 audit row, 1 idempotency row)');

-- =================================================================================================================
-- S7 11 AC-8 one open token per person (2): S holds N3's tea, so S cannot start N4's tea
-- =================================================================================================================
select is(pg_temp.s35('S', 401, 'o35:N4:tea'),
  (select jsonb_build_object('ok', false, 'code', 'open_token_exists', 'tokenNo', v.token_no, 'kind', 'tea',
                             'orderId', pg_temp.fx('o35:N3:tea'), 'centerId', pg_temp.fx('A'), 'centerName', c.name)
     from public.visits v join public.centers c on c.id = v.center_id where v.id = pg_temp.fx('v35:N3')),
  '11 AC-8 S (owner of N3''s tea) starts N4''s tea → open_token_exists {tokenNo, kind, orderId, centerId, centerName} of N3''s tea');
select is(pg_temp.row35('v35:N4') || ' ' || pg_temp.idem35('S', array[401]),
  'tea=queued shake=locked visit=active/null ended=null audit=0 rows=1 actions=order.start',
  '11 AC-8 open_token_exists: nothing written, stored after the claim');

-- =================================================================================================================
-- S8 AC-8 member_complete_tea (20)
-- =================================================================================================================
-- N4's tea to served by staff (setup, asserted; 11 A5: CA starts it, S holds N3's tea)
select is(
  format('%s %s %s', pg_temp.s35('CA', 501, 'o35:N4:tea') ->> 'state',
                     pg_temp.a35('CA', 502, 'o35:N4:tea', 'preparing') ->> 'state',
                     pg_temp.a35('CA', 520, 'o35:N4:tea', 'ready') ->> 'state'),  -- own key (A5 fix: 503 is N4's tea_done key, read by au35)
  'preparing ready served',
  'AC-8 setup: CA walks N4''s tea queued → preparing → ready → served (start, then two owner steps)');
select is(pg_temp.d35('N4', 503, 'v35:N4'),
  pg_temp.exp35('o35:N4:tea', false, 'completed', 'active', 'completed', 'queued'),
  'AC-8 N4 tea_done on own visit (tea served) → the AC-1 shape for the tea: state completed, shakeState queued');
select is(pg_temp.ts35('o35:N4:tea') || ' | ' || pg_temp.ts35('o35:N4:shake') || ' | ' || pg_temp.row35('v35:N4'),
  'state=completed queued_at=now preparing_at=now served_at=now completed_at=now cancelled_at=null changed=now queued_eq_changed=true | '
  'state=queued queued_at=now preparing_at=null served_at=null completed_at=null cancelled_at=null changed=now queued_eq_changed=true | '
  'tea=completed shake=queued visit=active/null ended=null audit=4',
  'AC-2/AC-8 tea completed_at = now(); the shake unlocked in the same call (queued_at = state_changed_at = now())');
select is(pg_temp.au35('o35:N4:tea', 503),
  pg_temp.aux35('N4', 'self', 'o35:N4:tea', 'A', 'served', 'completed', true, false),
  'AC-8/AC-21 audit: 1 order.advanced row, actor N4, actor_role self, object the tea order, shake_unlocked true');
select is(pg_temp.d35('N4', 504, 'v35:N4'),
  pg_temp.exp35('o35:N4:tea', true, 'completed', 'active', 'completed', 'queued'),
  'AC-8 tea already completed → noop:true with the current values');
select is(pg_temp.row35('v35:N4') || ' ' || pg_temp.idem35('N4', array[503, 504]),
  'tea=completed shake=queued visit=active/null ended=null audit=4 rows=2 actions=order.tea_done',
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
  'tea=completed shake=queued visit=active/null ended=null audit=4 | '
  'tea=served shake=locked visit=active/null ended=null audit=3 | '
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
  update public.orders set state = 'preparing', owner_id = gen_random_uuid() where id = v_tea;  -- 11 A5: start names an owner
  -- 11 A5 marker: before the cut-over the old trigger refuses ready, so the setup walk skips it (no file abort)
  if exists (select 1 from pg_constraint where conname = 'orders_owner_shape' and conrelid = 'public.orders'::regclass) then
    update public.orders set state = 'ready' where id = v_tea;
  end if;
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
  'rows=17 before_keys=state after_keys=kind,owner_id,shake_unlocked,state,token_no,visit_completed,visit_id;kind,shake_unlocked,state,token_no,visit_completed,visit_id',
  'AC-21 all 17 order.advanced rows: before key set exactly {state}; after key set {kind, owner_id, shake_unlocked, state, token_no, visit_completed, visit_id} (start/step, 11 U-6) or without owner_id (member tea_done, unchanged)');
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
                   where action in ('order.start', 'order.advance', 'order.tea_done') and response ->> 'ok' = 'true'
                     and response ->> 'noop' = 'false'))),
  'audit=17 transitions=17',
  'AC-5/AC-21 audit rows = transitions: 17 order.advanced rows = 17 stored non-noop accepts (noops and refusals write none)');
select is(
  (select format('roles=%s types=%s reasons_null=%s requests_set=%s centers_match=%s objects_are_orders=%s',
                 string_agg(distinct a.actor_role, ',' order by a.actor_role), string_agg(distinct a.object_type, ','),
                 bool_and(a.reason is null)::text, bool_and(a.request_id is not null)::text,
                 bool_and(a.center_id = o.center_id)::text, bool_and(o.id is not null)::text)
     from public.audit_events a left join public.orders o on o.id = a.object_id
    where a.action = 'order.advanced'),
  'roles=center_admin,self,staff types=order reasons_null=true requests_set=true centers_match=true objects_are_orders=true',
  'AC-21 every order.advanced row: actor_role staff | center_admin | self, object_type order (an order id), center_id = the order''s center, reason null, request_id set');


-- #################################################################################################################
-- PART 2 (A9): private.close_visit, public.queue_cancel_visit, public.queue_refund_visit (+ D-11, + tea_done order)
-- #################################################################################################################
-- Signatures (spec M2):
--   private.close_visit(p_visit_id uuid, p_reason public.visit_end_reason) returns jsonb (no EXECUTE for anyone)
--   public.queue_cancel_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid, p_reason text,
--       p_refund boolean) returns jsonb
--   public.queue_refund_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid, p_reason text)
--       returns jsonb
-- Responses (exact jsonb):
--   cancel ok   {ok:true, visitId, tokenNo, visitStatus:'cancelled', endReason:'staff_cancelled', teaState,
--               shakeState, refundEntryId (uuid | null)}  — no balance (O-5)
--   refund ok   {ok:true, entryId, visitId, tokenNo}      — no balance
--   refusals    {ok:false, code} + not_refundable {visitStatus}; already_refunded {entryId};
--               visit_not_active {visitStatus, endReason}
--   not stored: invalid_request, pin_change_required, not_found, forbidden, reason_required
--   stored after the claim ('visit.cancel' / 'ledger.refund'): ok, visit_not_active, not_refundable,
--               already_refunded, center_inactive
-- Step order (3): visit read → not_found; role at the visit's center (user_center_ids staff|center_admin) →
--   forbidden; own visit (v.user_id = p_actor) with a refund → forbidden (D-41); reason null or trimmed length
--   outside 3–200 → reason_required.
-- Audit (AC-21, R-6): cancel = exactly one `visit.cancelled` row (object_type visit, object_id = the visit (D-11),
--   center = the visit's center, reason = btrim(reason), request_id = key, actor_role staff | center_admin; before
--   {status, tea_state, shake_state}; after {status, end_reason, tea_state, shake_state, token_no, service_day,
--   refund_entry_id} + balance_after only with a refund). refund = exactly one `credit.refunded` row (object_type
--   ledger_entry, object_id = the refund entry; after {membership_id, visit_id, debit_entry_id, token_no, quantity,
--   balance_after}; its `before` is not asserted: the spec does not list it).
-- Fixtures (new here): members P1–P6 at A (+91 90000 03506–03511, opening balance 5 each), checked in at A, their
--   teas walked by S through queue_advance_order (A8) to queued / preparing / served / completed. Seeded visits used:
--   v5:XA@A:d6 (day_closed), v5:XA@A:d7 (staff_cancelled, d−7), v5:XA2@A:r (already refunded), v5:SM@A:now (SM's own
--   visit), v4:M2@A (paused membership), v5:MC@C:* (inactive C), v5:XB@B:c (D-11 cases, rolled back).
-- Red before A9 (A8 built; CI db): the D-11 cases (the A5 body ignores object_type / object_id: 'ok', want 23514);
--   the 3 catalog lines; every call of the two new functions ({"raised":"42883", … does not exist}); the state,
--   ledger, notes and audit lines after an accept (nothing moved); the tea_done order case (the visit is still
--   active, so tea_done answers center_inactive); the AC-21 aggregates (0 rows). Green before A9 (guards): the two
--   valid D-11 forms, the setup line, the "nothing written" lines after refusals.

-- P2.0 D-11 (5): the refund audit lookup is keyed on (object_type, object_id) --------------------------------------
-- as the owner, in a subtransaction that is always rolled back: a refund of v5:XB@B:c (cancelled, shake cancelled,
-- its debit, active B), its notes row (CB, center_admin) and one audit row of the given form; then the deferred
-- credit_ledger_refund_complete forced. Returns 'ok' or '<sqlstate> <message>'; the mode is deferred again after.
create function pg_temp.d11(p_mode text) returns text language plpgsql as $$
declare
  v text; v_e uuid := gen_random_uuid(); v_v uuid := pg_temp.fx('v5:XB@B:c'); v_u uuid := pg_temp.fx('XB');
  v_c uuid := pg_temp.fx('B'); v_m uuid := pg_temp.fx('m:XB@B'); v_action text; v_type text; v_obj uuid;
  v_after jsonb;
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  v_action := case when p_mode like 'refunded%' then 'credit.refunded' else 'visit.cancelled' end;
  v_type := case p_mode when 'cancelled_ok' then 'visit' when 'cancelled_other_visit' then 'visit'
                        when 'cancelled_other_type' then 'order' when 'refunded_ok' then 'ledger_entry'
                        when 'refunded_other_type' then 'visit' end;
  v_obj := case p_mode when 'cancelled_other_visit' then pg_temp.fx('v5:XB@B:now')
                       when 'refunded_ok' then v_e when 'refunded_other_type' then v_e else v_v end;
  if v_action = 'visit.cancelled' then
    v_after := jsonb_build_object('status', 'cancelled', 'end_reason', 'staff_cancelled', 'refund_entry_id', v_e);
  end if;
  begin
    insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity, visit_id)
    values (v_e, v_m, v_u, v_c, 'refund', 1, v_v);
    insert into public.credit_ledger_notes (entry_id, user_id, center_id, reason, actor_id, actor_role)
    values (v_e, v_u, v_c, 'E2E t35 d11 member left', pg_temp.fx('CB'), 'center_admin');
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, after)
    values (pg_temp.fx('CB'), 'center_admin', v_action, v_type, v_obj, v_c, 'E2E t35 d11 member left', v_after);
    begin
      set constraints public.credit_ledger_refund_complete immediate;
      v := 'ok';
    exception when others then
      v := sqlstate || ' ' || sqlerrm;
    end;
    raise exception 'd11 rollback' using errcode = 'WP035';
  exception
    when sqlstate 'WP035' then null;
    when others then v := 'setup failed: ' || sqlstate || ' ' || sqlerrm;
  end;
  set constraints public.credit_ledger_refund_complete deferred;
  return v;
end $$;
select is(pg_temp.d11('cancelled_other_visit'),
  '23514 credit_ledger: refund needs a reason, an actor and an audit row',
  'D-11: refund + notes + visit.cancelled audit whose after.refund_entry_id names the refund but whose object_id is ANOTHER visit → 23514 at commit');
select is(pg_temp.d11('cancelled_other_type'),
  '23514 credit_ledger: refund needs a reason, an actor and an audit row',
  'D-11: refund + notes + visit.cancelled audit (object_id = the visit, after.refund_entry_id = the refund) with object_type ''order'' (≠ visit) → 23514 at commit');
select is(pg_temp.d11('refunded_other_type'),
  '23514 credit_ledger: refund needs a reason, an actor and an audit row',
  'D-11: refund + notes + credit.refunded audit naming the refund with object_type ''visit'' (≠ ledger_entry) → 23514 at commit');
select is(pg_temp.d11('cancelled_ok'), 'ok',
  'D-11 guard: the visit.cancelled form with object_type visit, object_id = the refund''s visit → passes at commit');
select is(pg_temp.d11('refunded_ok'), 'ok',
  'D-11 guard: the credit.refunded form with object_type ledger_entry, object_id = the refund → passes at commit');

-- P2.1 catalog (3) ---------------------------------------------------------------------------------------------------
select ok(to_regprocedure('public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean)') is not null,
  'public.queue_cancel_visit(uuid, uuid, text, uuid, text, boolean) exists');
select ok(to_regprocedure('public.queue_refund_visit(uuid, uuid, text, uuid, text)') is not null,
  'public.queue_refund_visit(uuid, uuid, text, uuid, text) exists');
select ok(to_regprocedure('private.close_visit(uuid, public.visit_end_reason)') is not null,
  'private.close_visit(uuid, public.visit_end_reason) exists');

-- P2.2 personas P1–P6 (+91 90000 03506–03511, H-1) ------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, phone)
select format('00000000-0000-4000-8000-0000000350%s', lpad(n::text, 2, '0'))::uuid,
       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       format('u-35%s@users.wellnesspass.invalid', lpad(n::text, 2, '0')), format('9190000035%s', lpad(n::text, 2, '0'))
  from generate_series(6, 11) as g(n);
insert into public.profiles (id, display_name, phone_e164)
select format('00000000-0000-4000-8000-0000000350%s', lpad(n::text, 2, '0'))::uuid,
       format('E2E Q35 Member %s', n - 1), format('+9190000035%s', lpad(n::text, 2, '0'))
  from generate_series(6, 11) as g(n);
insert into public.auth_pins (user_id, pin_hash, must_change_pin)
select format('00000000-0000-4000-8000-0000000350%s', lpad(n::text, 2, '0'))::uuid, 'x', false
  from generate_series(6, 11) as g(n);
insert into public.center_memberships
  (id, user_id, center_id, phone_e164, display_name, status, status_changed_at,
   consent_confirmed_at, consent_confirmed_by, consent_actor_role, consent_notice_version, created_by)
select format('00000000-0000-4000-8000-0000000351%s', lpad(n::text, 2, '0'))::uuid,
       format('00000000-0000-4000-8000-0000000350%s', lpad(n::text, 2, '0'))::uuid,
       '00000000-0000-4000-8000-0000000c3001', format('+9190000035%s', lpad(n::text, 2, '0')),
       format('E2E Q35 Desk P%s', n - 5), 'active', null, now(), '00000000-0000-4000-8000-000000003006',
       'center_admin', 'r1-draft', '00000000-0000-4000-8000-000000003006'
  from generate_series(6, 11) as g(n);
-- opening balance 5 each (one statement per row, as above)
create function pg_temp.ob35() returns void language plpgsql as $$
begin
  for n in 6 .. 11 loop
    insert into public.credit_ledger (id, membership_id, user_id, center_id, entry_type, quantity) values
      (format('00000000-0000-4000-8000-0000000352%s', lpad(n::text, 2, '0'))::uuid,
       format('00000000-0000-4000-8000-0000000351%s', lpad(n::text, 2, '0'))::uuid,
       format('00000000-0000-4000-8000-0000000350%s', lpad(n::text, 2, '0'))::uuid,
       '00000000-0000-4000-8000-0000000c3001', 'opening_balance', 5);
  end loop;
end $$;
select pg_temp.ob35();
insert into pg_temp.iso_fx (label, id)
select x.p || (n - 5), format('00000000-0000-4000-8000-00000003%s%s', x.h, lpad(n::text, 2, '0'))::uuid
  from generate_series(6, 11) as g(n)
 cross join (values ('P', '50'), ('m:P', '51')) as x(p, h);
update pg_temp.iso_fx set label = label || '@A' where label ~ '^m:P[0-9]+$';
-- 11 A5: S2 = a second staff member at A (+91 90000 03512, created by CA), so the part 2 walks have a free owner while S
-- holds N3's tea and CA holds P2's (one open token per person, 11 AC-4)
insert into auth.users (id, instance_id, aud, role, email, phone) values
  ('00000000-0000-4000-8000-000000035012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'u-3512@users.wellnesspass.invalid', '919000003512');
insert into public.profiles (id, display_name, phone_e164) values
  ('00000000-0000-4000-8000-000000035012', 'E2E Q35 Staff A2', '+919000003512');
insert into public.auth_pins (user_id, pin_hash, must_change_pin) values ('00000000-0000-4000-8000-000000035012', 'x', false);
insert into public.role_assignments (id, user_id, role, center_id, created_by) values
  ('00000000-0000-4000-8000-0000000a3512', '00000000-0000-4000-8000-000000035012', 'staff',
   '00000000-0000-4000-8000-0000000c3001', '00000000-0000-4000-8000-000000003006');
insert into pg_temp.iso_fx (label, id) values ('S2', '00000000-0000-4000-8000-000000035012');

-- helpers (part 2) ---------------------------------------------------------------------------------------------------
create function pg_temp.cv(p_actor uuid, p_key uuid, p_hash text, p_visit uuid, p_reason text, p_refund boolean)
returns jsonb language sql as $$
  select pg_temp.call35(format(
    'select public.queue_cancel_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text, %L::boolean)',
    p_actor, p_key, p_hash, p_visit, p_reason, p_refund)) $$;
create function pg_temp.rv(p_actor uuid, p_key uuid, p_hash text, p_visit uuid, p_reason text) returns jsonb
language sql as $$
  select pg_temp.call35(format('select public.queue_refund_visit(%L::uuid, %L::uuid, %L::text, %L::uuid, %L::text)',
                               p_actor, p_key, p_hash, p_visit, p_reason)) $$;
-- by label: actor, key/hash number, visit label, reason, refund
create function pg_temp.c35(p_actor text, p_n int, p_visit text, p_reason text, p_refund boolean) returns jsonb
language sql as $$
  select pg_temp.cv(pg_temp.fx(p_actor), pg_temp.k35(p_n), pg_temp.h35(p_n), pg_temp.fx(p_visit), p_reason, p_refund) $$;
create function pg_temp.r35(p_actor text, p_n int, p_visit text, p_reason text) returns jsonb language sql as $$
  select pg_temp.rv(pg_temp.fx(p_actor), pg_temp.k35(p_n), pg_temp.h35(p_n), pg_temp.fx(p_visit), p_reason) $$;

-- the refund entry of a visit (as the owner; null when none)
create function pg_temp.rid35(p_visit text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform set_config('role', 'none', true);
  select e.id into v from public.credit_ledger e where e.visit_id = pg_temp.fx(p_visit) and e.entry_type = 'refund'
   order by e.created_at limit 1;
  return v;
end $$;
-- expected responses
create function pg_temp.xc35(p_visit text, p_tea text, p_shake text, p_refund boolean) returns jsonb
language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_visit); v_token int; v_r uuid;
begin
  perform set_config('role', 'none', true);
  select vv.token_no into v_token from public.visits vv where vv.id = v_id;
  v_r := pg_temp.rid35(p_visit);
  return jsonb_build_object('ok', true, 'visitId', v_id, 'tokenNo', v_token, 'visitStatus', 'cancelled',
                            'endReason', 'staff_cancelled', 'teaState', p_tea, 'shakeState', p_shake,
                            'refundEntryId', case when p_refund then coalesce(to_jsonb(v_r), '"<no refund row>"'::jsonb)
                                                  else 'null'::jsonb end);
end $$;
create function pg_temp.xr35(p_visit text) returns jsonb language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_visit); v_token int;
begin
  perform set_config('role', 'none', true);
  select vv.token_no into v_token from public.visits vv where vv.id = v_id;
  return jsonb_build_object('ok', true, 'entryId', coalesce(to_jsonb(pg_temp.rid35(p_visit)), '"<no refund row>"'::jsonb),
                            'visitId', v_id, 'tokenNo', v_token);
end $$;
create function pg_temp.nr35(p_status text) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitStatus', p_status) $$;
create function pg_temp.ar35(p_entry uuid) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', 'already_refunded', 'entryId', p_entry) $$;

-- a visit's refund rows, their notes and its membership's balance (SUM) (as the owner)
create function pg_temp.lg35(p_visit text, p_n int) returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_visit); v text;
begin
  perform set_config('role', 'none', true);
  select format('refunds=%s rows=[%s] notes=[%s] balance=%s',
           (select count(*) from public.credit_ledger e where e.visit_id = v_id and e.entry_type = 'refund'),
           (select string_agg(format('qty=%s m=%s u=%s c=%s sub=%s void=%s ref=%s', e.quantity,
                                     pg_temp.lbl(e.membership_id), pg_temp.lbl(e.user_id), pg_temp.lbl(e.center_id),
                                     coalesce(e.subscription_id::text, 'null'), coalesce(e.voids_entry_id::text, 'null'),
                                     coalesce(e.order_ref, 'null')), ';')
              from public.credit_ledger e where e.visit_id = v_id and e.entry_type = 'refund'),
           (select string_agg(format('reason=%s actor=%s role=%s u=%s c=%s request=%s', n.reason, pg_temp.lbl(n.actor_id),
                                     n.actor_role, pg_temp.lbl(n.user_id), pg_temp.lbl(n.center_id),
                                     case when n.request_id = pg_temp.k35(p_n) then 'key'
                                          else coalesce(n.request_id::text, 'null') end), ';')
              from public.credit_ledger_notes n join public.credit_ledger e on e.id = n.entry_id
             where e.visit_id = v_id and e.entry_type = 'refund'),
           (select sum(e.quantity) from public.credit_ledger e where e.membership_id = vv.membership_id))
    into v from public.visits vv where vv.id = v_id;
  return coalesce(v, '<no visit>');
end $$;

-- the visit.cancelled audit row(s) of one visit + key (as the owner) and the expected text
create function pg_temp.vc35(p_visit text, p_n int) returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_visit); v text;
begin
  perform set_config('role', 'none', true);
  select format('n=%s actor=%s role=%s type=%s center=%s reason=%s before=%s after=%s',
                count(*), string_agg(pg_temp.lbl(a.actor_id), ','), string_agg(a.actor_role, ','),
                string_agg(a.object_type, ','), string_agg(pg_temp.lbl(a.center_id), ','),
                coalesce(string_agg(a.reason, ','), 'null'), string_agg(a.before::text, ','),
                string_agg(a.after::text, ','))
    into v
    from public.audit_events a
   where a.action = 'visit.cancelled' and a.object_id = v_id and a.request_id = pg_temp.k35(p_n);
  return v;
end $$;
create function pg_temp.vcx35(p_actor text, p_role text, p_visit text, p_reason text, p_tea_before text,
                              p_shake_before text, p_tea_after text, p_shake_after text, p_refund boolean)
returns text language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_visit); r record; v_after jsonb;
begin
  perform set_config('role', 'none', true);
  select vv.token_no, vv.service_day, vv.membership_id, pg_temp.lbl(vv.center_id) as center
    into r from public.visits vv where vv.id = v_id;
  v_after := jsonb_build_object('status', 'cancelled', 'end_reason', 'staff_cancelled', 'tea_state', p_tea_after,
                                'shake_state', p_shake_after, 'token_no', r.token_no, 'service_day', r.service_day,
                                'refund_entry_id', case when p_refund
                                                        then coalesce(to_jsonb(pg_temp.rid35(p_visit)), '"<no refund row>"'::jsonb)
                                                        else 'null'::jsonb end);
  if p_refund then
    v_after := v_after || jsonb_build_object('balance_after',
                 (select sum(e.quantity) from public.credit_ledger e where e.membership_id = r.membership_id));
  end if;
  return format('n=1 actor=%s role=%s type=visit center=%s reason=%s before=%s after=%s', p_actor, p_role, r.center,
                p_reason,
                jsonb_build_object('status', 'active', 'tea_state', p_tea_before, 'shake_state', p_shake_before)::text,
                v_after::text);
end $$;

-- the credit.refunded audit row(s) of one key (as the owner) and the expected text
create function pg_temp.cr35(p_visit text, p_n int) returns text language plpgsql as $$
declare v text; v_r uuid := pg_temp.rid35(p_visit);
begin
  perform set_config('role', 'none', true);
  select format('n=%s actor=%s role=%s type=%s object_is_refund=%s center=%s reason=%s after=%s',
                count(*), string_agg(pg_temp.lbl(a.actor_id), ','), string_agg(a.actor_role, ','),
                string_agg(a.object_type, ','), coalesce(bool_and(a.object_id = v_r)::text, 'null'),
                string_agg(pg_temp.lbl(a.center_id), ','), coalesce(string_agg(a.reason, ','), 'null'),
                string_agg(a.after::text, ','))
    into v
    from public.audit_events a
   where a.action = 'credit.refunded' and a.request_id = pg_temp.k35(p_n);
  return v;
end $$;
create function pg_temp.crx35(p_actor text, p_role text, p_visit text, p_reason text) returns text
language plpgsql as $$
declare v_id uuid := pg_temp.fx(p_visit); r record;
begin
  perform set_config('role', 'none', true);
  select vv.token_no, vv.membership_id, pg_temp.lbl(vv.center_id) as center,
         (select e.id from public.credit_ledger e where e.visit_id = vv.id and e.entry_type = 'debit') as debit,
         (select sum(e.quantity) from public.credit_ledger e where e.membership_id = vv.membership_id) as balance
    into r from public.visits vv where vv.id = v_id;
  return format('n=1 actor=%s role=%s type=ledger_entry object_is_refund=true center=%s reason=%s after=%s', p_actor,
                p_role, r.center, p_reason,
                jsonb_build_object('membership_id', r.membership_id, 'visit_id', v_id, 'debit_entry_id', r.debit,
                                   'token_no', r.token_no, 'quantity', 1, 'balance_after', r.balance)::text);
end $$;

-- global write counters for cancel / refund (as the owner)
create function pg_temp.gw9() returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  select format('cancel_audit=%s refund_audit=%s refunds=%s refund_notes=%s idem=%s',
                (select count(*) from public.audit_events where action = 'visit.cancelled'),
                (select count(*) from public.audit_events where action = 'credit.refunded'),
                (select count(*) from public.credit_ledger where entry_type = 'refund'),
                (select count(*) from public.credit_ledger_notes n join public.credit_ledger e on e.id = n.entry_id
                  where e.entry_type = 'refund'),
                (select count(*) from public.idempotency_keys where action in ('visit.cancel', 'ledger.refund')))
    into v;
  return v;
end $$;

-- P2.3 setup guard (1): P1–P6 check in at A; the teas are walked (A8): P2 preparing, P3 served, P4 completed --------
-- 11 A5 (E-4): FIFO (AC-7) lets a token start only when no older one of its kind is queued, so P2, P3, P4 check in
-- before P1, P5, P6 (P1 stays queued for the cancel cases); S2 first serves N1b's tea (part 1's re-check-in, older
-- than every P tea); CA starts P2 (and holds it until its cancel), S2 walks P3 and P4 (start, then owner steps through
-- ready; Tea done by S2).
create temp table ci35b (n text primary key, r jsonb);
insert into pg_temp.ci35b (n, r) select 'P2', pg_temp.ci35('P2', 602, 'P2');
insert into pg_temp.ci35b (n, r) select 'P3', pg_temp.ci35('P3', 603, 'P3');
insert into pg_temp.ci35b (n, r) select 'P4', pg_temp.ci35('P4', 604, 'P4');
insert into pg_temp.ci35b (n, r) select 'P1', pg_temp.ci35('P1', 601, 'P1');
insert into pg_temp.ci35b (n, r) select 'P5', pg_temp.ci35('P5', 605, 'P5');
insert into pg_temp.ci35b (n, r) select 'P6', pg_temp.ci35('P6', 606, 'P6');
create function pg_temp.walk35() returns text language plpgsql as $$
declare v text := '';
begin
  -- N1's second visit (N1b, part 1 AC-3) is the oldest queued tea at A: S2 serves it first (FIFO)
  v := v || coalesce(pg_temp.s35('S2', 607, 'o35:N1b:tea') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.a35('S2', 608, 'o35:N1b:tea', 'preparing') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.a35('S2', 609, 'o35:N1b:tea', 'ready') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.s35('CA', 611, 'o35:P2:tea') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.s35('S2', 612, 'o35:P3:tea') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.a35('S2', 613, 'o35:P3:tea', 'preparing') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.a35('S2', 614, 'o35:P3:tea', 'ready') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.s35('S2', 615, 'o35:P4:tea') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.a35('S2', 616, 'o35:P4:tea', 'preparing') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.a35('S2', 617, 'o35:P4:tea', 'ready') ->> 'state', '?') || ' ';
  v := v || coalesce(pg_temp.a35('S2', 618, 'o35:P4:tea', 'served') ->> 'state', '?');
  return v;
exception when others then
  -- 11 A5: before the cut-over part 1 cannot finish (no queue_start_order), so N1b may be missing; the guard row then
  -- fails with the reason instead of aborting the file
  return v || 'setup failed: ' || sqlstate || ' ' || sqlerrm;
end $$;
select is(
  pg_temp.walk35() || ' | ' ||
  (select string_agg(c.n || '=' || coalesce(c.r ->> 'ok', c.r::text) || ':' ||
                     coalesce(pg_temp.row35('v35:' || c.n), '?'), '; ' order by c.n) from pg_temp.ci35b c),
  'preparing ready served preparing preparing ready served preparing ready served completed | '
  'P1=true:tea=queued shake=locked visit=active/null ended=null audit=0; '
  'P2=true:tea=preparing shake=locked visit=active/null ended=null audit=1; '
  'P3=true:tea=served shake=locked visit=active/null ended=null audit=3; '
  'P4=true:tea=completed shake=queued visit=active/null ended=null audit=4; '
  'P5=true:tea=queued shake=locked visit=active/null ended=null audit=0; '
  'P6=true:tea=queued shake=locked visit=active/null ended=null audit=0',
  'part 2 setup (guard): P1–P6 checked in at A; teas walked (11: CA starts P2; S2 walks P3 and P4 through ready): P2 preparing, P3 served, P4 completed (shake queued)');
select is(pg_temp.gw9(), 'cancel_audit=0 refund_audit=1 refunds=1 refund_notes=1 idem=0',
  'part 2 baseline (guard): only the seeded refund of v5:XA2@A:r (1 refund, 1 notes row, 1 credit.refunded row), no cancel');

-- P2.4 (0) invalid_request (12) ------------------------------------------------------------------------------------
select is(pg_temp.cv(null, pg_temp.k35(620), pg_temp.h35(620), pg_temp.fx('v35:P6'), 'E2E member left', false),
  pg_temp.err35('invalid_request'), 'cancel (0): null actor → invalid_request');
select is(pg_temp.cv(pg_temp.fx('S'), null, pg_temp.h35(620), pg_temp.fx('v35:P6'), 'E2E member left', false),
  pg_temp.err35('invalid_request'), 'cancel (0): null key → invalid_request');
select is(pg_temp.cv(pg_temp.fx('S'), pg_temp.k35(620), null, pg_temp.fx('v35:P6'), 'E2E member left', false),
  pg_temp.err35('invalid_request'), 'cancel (0): null hash → invalid_request');
select is(pg_temp.cv(pg_temp.fx('S'), pg_temp.k35(620), upper(pg_temp.h35(620)), pg_temp.fx('v35:P6'), 'E2E member left', false),
  pg_temp.err35('invalid_request'), 'cancel (0): malformed hash (upper-case hex) → invalid_request');
select is(pg_temp.cv(pg_temp.fx('S'), pg_temp.k35(620), pg_temp.h35(620), null, 'E2E member left', false),
  pg_temp.err35('invalid_request'), 'cancel (0): null visit → invalid_request');
select is(pg_temp.cv(pg_temp.fx('S'), pg_temp.k35(620), pg_temp.h35(620), pg_temp.fx('v35:P6'), 'E2E member left', null),
  pg_temp.err35('invalid_request'), 'cancel (0): null refund (not a boolean) → invalid_request');
select is(pg_temp.rv(null, pg_temp.k35(621), pg_temp.h35(621), pg_temp.fx('v5:XA@A:d6'), 'E2E member left'),
  pg_temp.err35('invalid_request'), 'refund (0): null actor → invalid_request');
select is(pg_temp.rv(pg_temp.fx('S'), null, pg_temp.h35(621), pg_temp.fx('v5:XA@A:d6'), 'E2E member left'),
  pg_temp.err35('invalid_request'), 'refund (0): null key → invalid_request');
select is(pg_temp.rv(pg_temp.fx('S'), pg_temp.k35(621), null, pg_temp.fx('v5:XA@A:d6'), 'E2E member left'),
  pg_temp.err35('invalid_request'), 'refund (0): null hash → invalid_request');
select is(pg_temp.rv(pg_temp.fx('S'), pg_temp.k35(621), 'abc', pg_temp.fx('v5:XA@A:d6'), 'E2E member left'),
  pg_temp.err35('invalid_request'), 'refund (0): malformed hash → invalid_request');
select is(pg_temp.rv(pg_temp.fx('S'), pg_temp.k35(621), pg_temp.h35(621), null, 'E2E member left'),
  pg_temp.err35('invalid_request'), 'refund (0): null visit → invalid_request');
select is(pg_temp.gw9() || ' ' || pg_temp.row35('v35:P6') || ' | ' || pg_temp.lg35('v5:XA@A:d6', 621),
  'cancel_audit=0 refund_audit=1 refunds=1 refund_notes=1 idem=0 '
  'tea=queued shake=locked visit=active/null ended=null audit=0 | refunds=0 rows=[] notes=[] balance=7',
  'invalid_request (guard): nothing written, nothing stored');

-- P2.5 (2) gate, (3) visit / authZ / D-41 / reason (24): before the claim, not stored -----------------------------
select is(pg_temp.c35('T', 630, 'v35:P6', 'E2E member left', false), pg_temp.err35('pin_change_required'),
  'cancel (2): T (PIN change pending) → pin_change_required');
select is(pg_temp.r35('T', 631, 'v5:XA@A:d6', 'E2E member left'), pg_temp.err35('pin_change_required'),
  'refund (2): T (PIN change pending) → pin_change_required');
select is(pg_temp.c35('S', 632, 'x:unknown', 'E2E member left', false), pg_temp.err35('not_found'),
  'cancel (3): unknown visit → not_found');
select is(pg_temp.r35('S', 633, 'x:unknown', 'E2E member left'), pg_temp.err35('not_found'),
  'refund (3): unknown visit → not_found');
select is(pg_temp.c35(p, 633 + i, 'v35:P6', 'E2E member left', false), pg_temp.err35('forbidden'),
          format('AC-7 cancel (3): %s on a visit at A → forbidden', d))
  from (values (1, 'SB', 'SB (staff of B)'), (2, 'M', 'M (member at A, no staff role)'),
               (3, 'CB', 'CB (center admin of B)'),
               (4, 'PA', 'PA (platform admin, no center role at A; D-56)')) as x(i, p, d)
 order by i;
select is(pg_temp.c35('SC', 638, 'v5:MC@C:now', 'E2E member left', false), pg_temp.err35('forbidden'),
  'AC-11 cancel (3): SC (staff only at inactive C) → forbidden before the claim (inactive centers grant nothing)');
select is(pg_temp.r35('SC', 639, 'v5:MC@C:c', 'E2E member left'), pg_temp.err35('forbidden'),
  'AC-11 refund (3): SC on a cancelled visit at inactive C → forbidden before the claim');
select is(pg_temp.r35('CA', 640, 'v5:MC@C:c', 'E2E member left'), pg_temp.err35('forbidden'),
  'refund (3): CA (center admin of A) on a visit at C → forbidden');
select is(pg_temp.r35('CB', 641, 'v5:XA@A:d6', 'E2E member left'), pg_temp.err35('forbidden'),
  'refund (3): CB (center admin of B) on a visit at A → forbidden');
select is(pg_temp.r35('PA', 642, 'v5:XA@A:d6', 'E2E member left'), pg_temp.err35('forbidden'),
  'refund (3): PA without a center role → forbidden (D-56)');
select is(pg_temp.c35('SM', 643, 'v5:SM@A:now', 'E2E my own visit', true), pg_temp.err35('forbidden'),
  'AC-11/D-41 cancel with refund:true of one''s OWN visit (SM, staff@A + member@A) → forbidden');
select is(pg_temp.r35('SM', 644, 'v5:SM@A:now', 'E2E my own visit'), pg_temp.err35('forbidden'),
  'AC-11/D-41 refund of one''s own visit → forbidden (step (3), before the visit-state check)');
select is(pg_temp.c35('S', 645, 'v35:P6', null, false), pg_temp.err35('reason_required'),
  'AC-9 cancel: reason null → reason_required');
select is(pg_temp.c35('S', 646, 'v35:P6', '  ab  ', false), pg_temp.err35('reason_required'),
  'AC-9 cancel: reason of 2 trimmed characters → reason_required');
select is(pg_temp.c35('S', 647, 'v35:P6', '  ' || rpad('E2E long reason ', 201, 'y') || '  ', false),
  pg_temp.err35('reason_required'), 'AC-9 cancel: reason of 201 trimmed characters → reason_required');
select is(pg_temp.c35('S', 648, 'v35:P6', '      ', true), pg_temp.err35('reason_required'),
  'AC-10 cancel with refund: blank reason → reason_required');
select is(pg_temp.r35('CA', 649, 'v5:XA@A:d6', null), pg_temp.err35('reason_required'),
  'AC-11 refund: reason null → reason_required');
select is(pg_temp.r35('CA', 650, 'v5:XA@A:d6', ' ab '), pg_temp.err35('reason_required'),
  'AC-11 refund: reason of 2 trimmed characters → reason_required');
select is(pg_temp.r35('CA', 651, 'v5:XA@A:d6', rpad('E2E long reason ', 201, 'y')), pg_temp.err35('reason_required'),
  'AC-11 refund: reason of 201 characters → reason_required');
-- precedence inside (3): not_found, forbidden (role, then D-41), then reason_required; (2) before (3)
select is(pg_temp.c35('SB', 652, 'v35:P6', null, false), pg_temp.err35('forbidden'),
  '(3) precedence: SB with a null reason → forbidden (authZ before the reason rule)');
select is(pg_temp.c35('S', 653, 'x:unknown', null, true), pg_temp.err35('not_found'),
  '(3) precedence: unknown visit with a null reason → not_found');
select is(pg_temp.c35('SM', 654, 'v5:SM@A:now', 'x', true), pg_temp.err35('forbidden'),
  '(3) precedence: own visit + refund with a bad reason → forbidden (D-41 before the reason rule)');
select is(pg_temp.c35('T', 655, 'x:unknown', null, false), pg_temp.err35('pin_change_required'),
  '(2) before (3): T on an unknown visit with a null reason → pin_change_required');
select is(pg_temp.gw9() || ' ' || pg_temp.row35('v35:P6') || ' | ' || pg_temp.row35('v5:SM@A:now') || ' | '
          || pg_temp.row35('v5:MC@C:now') || ' | ' || pg_temp.lg35('v5:XA@A:d6', 0) || ' | '
          || pg_temp.lg35('v5:MC@C:c', 0),
  'cancel_audit=0 refund_audit=1 refunds=1 refund_notes=1 idem=0 '
  'tea=queued shake=locked visit=active/null ended=null audit=0 | '
  'tea=completed shake=preparing visit=active/null ended=null audit=1 | '
  'tea=queued shake=locked visit=active/null ended=null audit=0 | '
  'refunds=0 rows=[] notes=[] balance=7 | refunds=0 rows=[] notes=[] balance=8',
  '(2)/(3) refusals (guard): nothing written, nothing stored (no idempotency row for any of them)');

-- P2.6 AC-9 cancel without refund from tea queued (P1), preparing (P2), served (P3) (19) ---------------------------
select is(pg_temp.c35('S', 701, 'v35:P1', '  E2E member left early  ', false),
  pg_temp.xc35('v35:P1', 'cancelled', 'cancelled', false),
  'AC-9 S cancels P1 (tea queued) → {ok, visitId, tokenNo, visitStatus cancelled, endReason staff_cancelled, teaState cancelled, shakeState cancelled, refundEntryId null}');
select is(pg_temp.ts35('o35:P1:tea') || ' | ' || pg_temp.ts35('o35:P1:shake') || ' | ' || pg_temp.row35('v35:P1'),
  'state=cancelled queued_at=now preparing_at=null served_at=null completed_at=null cancelled_at=now changed=now queued_eq_changed=true | '
  'state=cancelled queued_at=null preparing_at=null served_at=null completed_at=null cancelled_at=now changed=now queued_eq_changed=false | '
  'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ended=now audit=0',
  'AC-9 P1: tea queued → cancelled and shake locked → cancelled (cancelled_at = now()); visit cancelled/staff_cancelled, ended_at = now()');
select is(pg_temp.vc35('v35:P1', 701),
  pg_temp.vcx35('S', 'staff', 'v35:P1', 'E2E member left early', 'queued', 'locked', 'cancelled', 'cancelled', false),
  'AC-9/AC-21 P1: one visit.cancelled row (actor S, staff, object the visit, center A, reason trimmed, before {status, tea_state, shake_state}, after {…, refund_entry_id null}, no balance_after)');
select is(pg_temp.lg35('v35:P1', 701), 'refunds=0 rows=[] notes=[] balance=4',
  'AC-9 P1: no refund, the debit stays (balance = SUM = 5 − 1 = 4)');
select is(pg_temp.c35('CA', 702, 'v35:P2', 'abc', false),
  pg_temp.xc35('v35:P2', 'cancelled', 'cancelled', false),
  'AC-9 CA cancels P2 (tea preparing) with a 3-character reason → ok, teaState cancelled, shakeState cancelled');
select is(pg_temp.ts35('o35:P2:tea') || ' | ' || pg_temp.row35('v35:P2'),
  'state=cancelled queued_at=now preparing_at=now served_at=null completed_at=null cancelled_at=now changed=now queued_eq_changed=true | '
  'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ended=now audit=1',
  'AC-9 P2: tea preparing → cancelled (cancelled_at = now(), preparing_at kept); visit cancelled/staff_cancelled');
select is(pg_temp.vc35('v35:P2', 702),
  pg_temp.vcx35('CA', 'center_admin', 'v35:P2', 'abc', 'preparing', 'locked', 'cancelled', 'cancelled', false),
  'AC-9/AC-21 P2: one visit.cancelled row, actor CA with actor_role center_admin');
select is(pg_temp.lg35('v35:P2', 702), 'refunds=0 rows=[] notes=[] balance=4',
  'AC-9 P2: no refund, balance 4');
select is(pg_temp.c35('S', 703, 'v35:P3', '  ' || rpad('E2E long reason ', 200, 'z') || '  ', false),
  pg_temp.xc35('v35:P3', 'served', 'cancelled', false),
  'AC-9/R-7 S cancels P3 (tea served) with a 200-character trimmed reason → ok, teaState served (kept), shakeState cancelled');
select is(pg_temp.ts35('o35:P3:tea') || ' | ' || pg_temp.ts35('o35:P3:shake') || ' | ' || pg_temp.row35('v35:P3'),
  'state=served queued_at=now preparing_at=now served_at=now completed_at=null cancelled_at=null changed=now queued_eq_changed=true | '
  'state=cancelled queued_at=null preparing_at=null served_at=null completed_at=null cancelled_at=now changed=now queued_eq_changed=false | '
  'tea=served shake=cancelled visit=cancelled/staff_cancelled ended=now audit=3',
  'AC-9/R-7 P3: the served tea keeps its state (no cancelled_at); the locked shake → cancelled; visit cancelled/staff_cancelled');
select is(pg_temp.vc35('v35:P3', 703),
  pg_temp.vcx35('S', 'staff', 'v35:P3', rpad('E2E long reason ', 200, 'z'), 'served', 'locked', 'served', 'cancelled', false),
  'AC-9/AC-21 P3: one visit.cancelled row with the 200-character reason, after.tea_state served');
select is(pg_temp.lg35('v35:P3', 703), 'refunds=0 rows=[] notes=[] balance=4',
  'AC-9 P3: no refund, balance 4');
select is(pg_temp.idem35('S', array[701, 703]) || ' ' || pg_temp.idem35('CA', array[702]) || ' '
          || coalesce((pg_temp.stored35('S', 701) = pg_temp.xc35('v35:P1', 'cancelled', 'cancelled', false))::text, 'null'),
  'rows=2 actions=visit.cancel rows=1 actions=visit.cancel true',
  'AC-6 each cancel stored under action visit.cancel with its hash; the stored response = the returned one');
select is(pg_temp.c35('S', 701, 'v35:P1', '  E2E member left early  ', false),
  pg_temp.xc35('v35:P1', 'cancelled', 'cancelled', false),
  'AC-6 cancel replay (same key, same hash) → the identical response, though the visit is no longer active');
select is(pg_temp.cv(pg_temp.fx('S'), pg_temp.k35(701), pg_temp.h35(799), pg_temp.fx('v35:P1'), 'E2E member left', true),
  pg_temp.err35('idempotency_conflict'), 'AC-6 cancel same key + other body → idempotency_conflict');
select is(pg_temp.c35('CA', 704, 'v35:P1', 'E2E cancel again', false), pg_temp.vna35('cancelled', 'staff_cancelled'),
  'AC-9 cancel of a staff-cancelled visit (new key) → visit_not_active {visitStatus cancelled, endReason staff_cancelled}');
select is(pg_temp.c35('S', 705, 'v35:N1', 'E2E cancel served', true), pg_temp.vna35('completed', 'served'),
  'AC-9 cancel (with refund) of a completed visit → visit_not_active {completed, served}');
select is(pg_temp.c35('S', 706, 'v5:XA@A:d6', 'E2E cancel closed', false), pg_temp.vna35('cancelled', 'day_closed'),
  'AC-9 cancel of a day-closed visit → visit_not_active {cancelled, day_closed}');
select is(pg_temp.gw9() || ' ' || pg_temp.row35('v35:P1') || ' ' || pg_temp.idem35('CA', array[704]) || ' '
          || pg_temp.idem35('S', array[705, 706]) || ' '
          || coalesce((pg_temp.stored35('S', 705) = pg_temp.vna35('completed', 'served'))::text, 'null'),
  'cancel_audit=3 refund_audit=1 refunds=1 refund_notes=1 idem=6 '
  'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ended=now audit=0 '
  'rows=1 actions=visit.cancel rows=2 actions=visit.cancel true',
  'AC-6/AC-9 replay, conflict and visit_not_active wrote nothing (3 visit.cancelled rows for 3 cancels); visit_not_active stored');

-- P2.7 AC-10 cancel with refund (R-6: one call, one audit row) (11) --------------------------------------------------
select is(pg_temp.c35('S', 711, 'v35:P4', '  E2E shake not made  ', true),
  pg_temp.xc35('v35:P4', 'completed', 'cancelled', true),
  'AC-10 S cancels P4 (tea completed, shake queued) with refund:true → ok, teaState completed (kept), shakeState cancelled, refundEntryId = the refund (no balance in the response)');
select is(pg_temp.ts35('o35:P4:tea') || ' | ' || pg_temp.ts35('o35:P4:shake') || ' | ' || pg_temp.row35('v35:P4'),
  'state=completed queued_at=now preparing_at=now served_at=now completed_at=now cancelled_at=null changed=now queued_eq_changed=true | '
  'state=cancelled queued_at=now preparing_at=null served_at=null completed_at=null cancelled_at=now changed=now queued_eq_changed=true | '
  'tea=completed shake=cancelled visit=cancelled/staff_cancelled ended=now audit=4',
  'AC-10/R-7 P4: completed tea kept; queued shake → cancelled; visit cancelled/staff_cancelled');
select is(pg_temp.lg35('v35:P4', 711),
  'refunds=1 rows=[qty=1 m=m:P4@A u=P4 c=A sub=null void=null ref=null] '
  'notes=[reason=E2E shake not made actor=S role=staff u=P4 c=A request=key] balance=5',
  'AC-10 P4: one refund +1 (visit_id = P4''s visit, same membership), one notes row (trimmed reason, actor S, staff, request_id = key); balance = SUM = 5 − 1 + 1');
select is(pg_temp.vc35('v35:P4', 711),
  pg_temp.vcx35('S', 'staff', 'v35:P4', 'E2E shake not made', 'completed', 'queued', 'completed', 'cancelled', true),
  'AC-10/AC-21 P4: one visit.cancelled row with after.refund_entry_id = the refund and after.balance_after = 5');
select is(
  (select format('visit_cancelled=%s credit_refunded=%s',
                 (select count(*) from public.audit_events a where a.action = 'visit.cancelled' and a.object_id = pg_temp.fx('v35:P4')),
                 (select count(*) from public.audit_events a where a.action = 'credit.refunded'
                     and a.object_id is not distinct from pg_temp.rid35('v35:P4')))),
  'visit_cancelled=1 credit_refunded=0',
  'R-6 cancel + refund = exactly one audit row (no separate credit.refunded row)');
select is(pg_temp.c35('S', 711, 'v35:P4', '  E2E shake not made  ', true),
  pg_temp.xc35('v35:P4', 'completed', 'cancelled', true),
  'AC-6 cancel+refund replay → the identical response');
select is(pg_temp.lg35('v35:P4', 711) || ' ' || pg_temp.idem35('S', array[711]),
  'refunds=1 rows=[qty=1 m=m:P4@A u=P4 c=A sub=null void=null ref=null] '
  'notes=[reason=E2E shake not made actor=S role=staff u=P4 c=A request=key] balance=5 rows=1 actions=visit.cancel',
  'AC-6 replay: still one refund, balance 5, one idempotency row');
select is(pg_temp.c35('CA', 712, 'v35:P5', 'E2E member unwell', true),
  pg_temp.xc35('v35:P5', 'cancelled', 'cancelled', true),
  'AC-10 CA cancels P5 (tea queued) with refund:true → ok, refundEntryId set');
select is(pg_temp.lg35('v35:P5', 712) || ' | ' || pg_temp.row35('v35:P5'),
  'refunds=1 rows=[qty=1 m=m:P5@A u=P5 c=A sub=null void=null ref=null] '
  'notes=[reason=E2E member unwell actor=CA role=center_admin u=P5 c=A request=key] balance=5 | '
  'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ended=now audit=0',
  'AC-10 P5: refund + notes with actor_role center_admin; balance 5; orders cancelled');
select is(pg_temp.vc35('v35:P5', 712),
  pg_temp.vcx35('CA', 'center_admin', 'v35:P5', 'E2E member unwell', 'queued', 'locked', 'cancelled', 'cancelled', true),
  'AC-10/AC-21 P5: one visit.cancelled row by CA (center_admin) with refund_entry_id and balance_after');
select is(pg_temp.c35('S', 713, 'v4:M2@A', 'E2E paused member left', true),
  pg_temp.xc35('v4:M2@A', 'completed', 'cancelled', true),
  'AC-11/O-2 S cancels with refund the visit of M2 (membership paused) → ok');
select is(pg_temp.lg35('v4:M2@A', 713) || ' '
          || (select status::text from public.center_memberships where id = pg_temp.fx('m:M2@A')),
  'refunds=1 rows=[qty=1 m=m:M2@A u=M2 c=A sub=null void=null ref=null] '
  'notes=[reason=E2E paused member left actor=S role=staff u=M2 c=A request=key] balance=3 paused',
  'AC-11 paused: refund +1 written (balance 3 − 1 + 1 = 3); the membership stays paused');

-- P2.8 AC-10/AC-11 refund of a cancelled visit, refusals after the claim (21) ---------------------------------------
select is(pg_temp.r35('CA', 721, 'v35:P6', 'E2E refund too early'), pg_temp.nr35('active'),
  'AC-11 refund of an ACTIVE visit → not_refundable {visitStatus active}');
select is(pg_temp.c35('S', 722, 'v35:P6', 'E2E member left', false),
  pg_temp.xc35('v35:P6', 'cancelled', 'cancelled', false),
  'AC-9 S cancels P6 without refund → ok, refundEntryId null');
select is(pg_temp.r35('CA', 723, 'v35:P6', '  E2E refund after cancel  '), pg_temp.xr35('v35:P6'),
  'AC-10 CA refunds the staff-cancelled P6 → {ok, entryId, visitId, tokenNo} (no balance)');
select is(pg_temp.lg35('v35:P6', 723),
  'refunds=1 rows=[qty=1 m=m:P6@A u=P6 c=A sub=null void=null ref=null] '
  'notes=[reason=E2E refund after cancel actor=CA role=center_admin u=P6 c=A request=key] balance=5',
  'AC-10 P6: one refund +1, one notes row (trimmed reason, CA, center_admin, request_id = key); balance 5');
select is(pg_temp.cr35('v35:P6', 723),
  pg_temp.crx35('CA', 'center_admin', 'v35:P6', 'E2E refund after cancel'),
  'AC-10/AC-21 P6: one credit.refunded row (object_type ledger_entry, object_id = the refund, center A, reason, after {membership_id, visit_id, debit_entry_id, token_no, quantity 1, balance_after 5})');
select is(pg_temp.r35('S', 724, 'v35:P6', 'E2E second refund'), pg_temp.ar35(pg_temp.rid35('v35:P6')),
  'AC-11 second refund of P6 (other key, other actor) → already_refunded {entryId = the first refund}');
select is(pg_temp.r35('CA', 723, 'v35:P6', '  E2E refund after cancel  '), pg_temp.xr35('v35:P6'),
  'AC-6 refund replay → the identical response');
select is(pg_temp.rv(pg_temp.fx('CA'), pg_temp.k35(723), pg_temp.h35(798), pg_temp.fx('v35:P6'), 'E2E other'),
  pg_temp.err35('idempotency_conflict'), 'AC-6 refund same key + other body → idempotency_conflict');
select is(pg_temp.lg35('v35:P6', 723) || ' ' || pg_temp.idem35('CA', array[721, 723]) || ' '
          || pg_temp.idem35('S', array[724]) || ' '
          || coalesce((pg_temp.stored35('CA', 721) = pg_temp.nr35('active'))::text, 'null') || ' '
          || coalesce((pg_temp.stored35('S', 724) = pg_temp.ar35(pg_temp.rid35('v35:P6')))::text, 'null'),
  'refunds=1 rows=[qty=1 m=m:P6@A u=P6 c=A sub=null void=null ref=null] '
  'notes=[reason=E2E refund after cancel actor=CA role=center_admin u=P6 c=A request=key] balance=5 '
  'rows=2 actions=ledger.refund rows=1 actions=ledger.refund true true',
  'AC-11 not_refundable / already_refunded / replay / conflict: still one refund; refusals stored under ledger.refund');
select is(pg_temp.r35('S', 725, 'v5:XA@A:d6', 'E2E no show yesterday'), pg_temp.xr35('v5:XA@A:d6'),
  'AC-10 S refunds a DAY-CLOSED visit (XA, d−6) → ok');
select is(pg_temp.cr35('v5:XA@A:d6', 725) || ' | ' || pg_temp.lg35('v5:XA@A:d6', 725),
  pg_temp.crx35('S', 'staff', 'v5:XA@A:d6', 'E2E no show yesterday') || ' | '
  || 'refunds=1 rows=[qty=1 m=m:XA@A u=XA c=A sub=null void=null ref=null] '
  'notes=[reason=E2E no show yesterday actor=S role=staff u=XA c=A request=key] balance=8',
  'AC-10 day-closed refund: one credit.refunded row (balance_after 8) and one notes row; balance 7 + 1 = 8');
select is(pg_temp.r35('CA', 726, 'v5:XA@A:d7', 'E2E refund last week'), pg_temp.xr35('v5:XA@A:d7'),
  'AC-11 no time limit in SQL: CA refunds a staff-cancelled visit of d−7 (served tea, cancelled shake) → ok');
select is(pg_temp.lg35('v5:XA@A:d7', 726),
  'refunds=1 rows=[qty=1 m=m:XA@A u=XA c=A sub=null void=null ref=null] '
  'notes=[reason=E2E refund last week actor=CA role=center_admin u=XA c=A request=key] balance=9',
  'AC-11 d−7 refund written; balance 9');
select is(pg_temp.r35('S', 727, 'v5:XA2@A:r', 'E2E refund again'), pg_temp.ar35(pg_temp.fx('e5:XA2@A:r:refund')),
  'AC-11 refund of the seeded refunded visit → already_refunded {entryId = e5:XA2@A:r:refund}');
select is(pg_temp.r35('S', 728, 'v35:N1', 'E2E refund served'), pg_temp.nr35('completed'),
  'AC-11 refund of a COMPLETED visit (shake served; 07 override) → not_refundable {visitStatus completed}');
select is(pg_temp.c35('SM', 729, 'v5:SM@A:now', 'E2E my own visit', false),
  pg_temp.xc35('v5:SM@A:now', 'completed', 'cancelled', false),
  'AC-7/AC-11 SM cancels their OWN visit without refund → ok (only the refund is refused)');
select is(pg_temp.r35('SM', 730, 'v5:SM@A:now', 'E2E my own visit'), pg_temp.err35('forbidden'),
  'AC-11/D-41 SM refunds their own (now cancelled) visit → forbidden');
select is(pg_temp.lg35('v5:SM@A:now', 0) || ' ' || pg_temp.row35('v5:SM@A:now') || ' '
          || pg_temp.idem35('SM', array[730]),
  'refunds=0 rows=[] notes=[] balance=0 tea=completed shake=cancelled visit=cancelled/staff_cancelled ended=now audit=1 '
  'rows=0 actions=none',
  'AC-11 own refund refused: nothing written, nothing stored; the own cancel kept the completed tea');
select is(pg_temp.r35('CA', 731, 'v5:SM@A:now', 'E2E staff member left'), pg_temp.xr35('v5:SM@A:now'),
  'AC-11 another staff member (CA) refunds SM''s cancelled visit → ok');
select is(pg_temp.lg35('v5:SM@A:now', 731),
  'refunds=1 rows=[qty=1 m=m:SM@A u=SM c=A sub=null void=null ref=null] '
  'notes=[reason=E2E staff member left actor=CA role=center_admin u=SM c=A request=key] balance=1',
  'AC-11 SM''s visit refunded by CA: balance 0 + 1 = 1');

-- P2.9 tea_done order (verifier A8): visit ended by staff cancel, center then deactivated → visit_not_active (2) ----
create function pg_temp.done_inactive35(p_member text, p_n int, p_visit text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('role', 'none', true);
  update public.centers set is_active = false where id = pg_temp.fx('A');
  r := pg_temp.d35(p_member, p_n, p_visit);
  perform set_config('role', 'none', true);
  update public.centers set is_active = true where id = pg_temp.fx('A');
  return r;
end $$;
select is(pg_temp.done_inactive35('P1', 732, 'v35:P1'), pg_temp.vna35('cancelled', 'staff_cancelled'),
  'AC-8 order (spec l.444): P1''s visit was cancelled by staff, then A is deactivated; tea_done → visit_not_active {cancelled, staff_cancelled} (checked before center_inactive)');
select is(pg_temp.row35('v35:P1') || ' ' || pg_temp.idem35('P1', array[732]) || ' '
          || coalesce((pg_temp.stored35('P1', 732) = pg_temp.vna35('cancelled', 'staff_cancelled'))::text, 'null') || ' '
          || (select is_active::text from public.centers where id = pg_temp.fx('A')),
  'tea=cancelled shake=cancelled visit=cancelled/staff_cancelled ended=now audit=0 rows=1 actions=order.tea_done true true',
  'AC-8 order case: nothing written, visit_not_active stored; A active again');

-- P2.10 AC-21 + reconciliation over every cancel / refund of this file (6) -----------------------------------------
select is(
  (select format('rows=%s before_keys=%s after_keys=%s', count(*),
                 (select string_agg(k.ks, ';' order by k.ks collate "C") from (select distinct (
                    select string_agg(x, ',' order by x collate "C") from jsonb_object_keys(a2.before) x) as ks
                    from public.audit_events a2 where a2.action = 'visit.cancelled') k),
                 (select string_agg(k.ks, ';' order by k.ks collate "C") from (select distinct (
                    select string_agg(x, ',' order by x collate "C") from jsonb_object_keys(a2.after) x) as ks
                    from public.audit_events a2 where a2.action = 'visit.cancelled') k))
     from public.audit_events a where a.action = 'visit.cancelled'),
  'rows=8 before_keys=shake_state,status,tea_state '
  'after_keys=balance_after,end_reason,refund_entry_id,service_day,shake_state,status,tea_state,token_no;'
  'end_reason,refund_entry_id,service_day,shake_state,status,tea_state,token_no',
  'AC-21 8 visit.cancelled rows: before keys exactly {shake_state, status, tea_state}; after keys exactly the 7 (no refund) or the 7 + balance_after (refund)');
select is(
  (select format('with_refund=%s without=%s balance_after_iff_refund=%s refund_ids_match=%s',
                 count(*) filter (where a.after ->> 'refund_entry_id' is not null),
                 count(*) filter (where a.after ->> 'refund_entry_id' is null),
                 bool_and((a.after ? 'balance_after') = (a.after ->> 'refund_entry_id' is not null))::text,
                 bool_and(a.after ->> 'refund_entry_id' is null
                          or exists (select 1 from public.credit_ledger e
                                      where e.id::text = a.after ->> 'refund_entry_id' and e.entry_type = 'refund'
                                        and e.visit_id = a.object_id))::text)
     from public.audit_events a where a.action = 'visit.cancelled'),
  'with_refund=3 without=5 balance_after_iff_refund=true refund_ids_match=true',
  'AC-21 balance_after only on visit.cancelled rows with a refund (P4, P5, M2); every refund_entry_id names a refund of that visit (object_id)');
select is(
  (select format('rows=%s after_keys=%s types=%s objects_are_refunds=%s',
                 count(*), string_agg(distinct (select string_agg(x, ',' order by x collate "C")
                                                  from jsonb_object_keys(a.after) x), ';'),
                 string_agg(distinct a.object_type, ','),
                 bool_and(exists (select 1 from public.credit_ledger e where e.id = a.object_id
                                     and e.entry_type = 'refund' and e.visit_id::text = a.after ->> 'visit_id'))::text)
     from public.audit_events a where a.action = 'credit.refunded' and a.request_id is not null),
  'rows=4 after_keys=balance_after,debit_entry_id,membership_id,quantity,token_no,visit_id types=ledger_entry objects_are_refunds=true',
  'AC-21 4 credit.refunded rows written by queue_refund_visit: after keys exactly the 6; object_type ledger_entry, object_id = a refund of after.visit_id');
select is(
  (select format('roles=%s reasons_set=%s requests_set=%s centers_match=%s pii=%s',
                 string_agg(distinct a.actor_role, ',' order by a.actor_role),
                 bool_and(a.reason is not null)::text, bool_and(a.request_id is not null)::text,
                 bool_and(a.center_id = vv.center_id)::text,
                 -- UUIDs (object/visit/debit ids) are stripped first: `e2e` is valid hex, so a random id could match.
                 count(*) filter (where regexp_replace(coalesce(a.before::text, '') || coalesce(a.after::text, ''),
                                                       '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '', 'gi')
                                        ~* '(e2e|iso4|iso5|ginger|lemon|warm|vanilla|desk|q35|\+91)'))
     from public.audit_events a
     join public.visits vv on vv.id = case when a.action = 'visit.cancelled' then a.object_id
                                           else (a.after ->> 'visit_id')::uuid end
    where a.action in ('visit.cancelled', 'credit.refunded') and a.request_id is not null),
  'roles=center_admin,staff reasons_set=true requests_set=true centers_match=true pii=0',
  'AC-21/D-23 every cancel/refund audit row: actor_role staff | center_admin, reason set, request_id set, center = the visit''s center; no reason, label, name or phone text in before/after');
select is(
  (select format('visit_cancelled=%s cancel_accepts=%s credit_refunded=%s refund_accepts=%s',
                 (select count(*) from public.audit_events where action = 'visit.cancelled'),
                 (select count(*) from public.idempotency_keys where action = 'visit.cancel' and response ->> 'ok' = 'true'),
                 (select count(*) from public.audit_events where action = 'credit.refunded' and request_id is not null),
                 (select count(*) from public.idempotency_keys where action = 'ledger.refund' and response ->> 'ok' = 'true'))),
  'visit_cancelled=8 cancel_accepts=8 credit_refunded=4 refund_accepts=4',
  'AC-21 audit rows = stored accepts (refusals write none): 8 cancels, 4 refunds');
select is(
  (select format('refunds=%s max_per_visit=%s on_cancelled_with_cancelled_shake=%s with_debit=%s notes_ok=%s',
                 count(*), max(c.n),
                 bool_and(vv.status = 'cancelled' and o.state = 'cancelled')::text,
                 bool_and(exists (select 1 from public.credit_ledger d where d.visit_id = e.visit_id
                                     and d.entry_type = 'debit' and d.quantity = -1
                                     and d.membership_id = e.membership_id))::text,
                 bool_and(exists (select 1 from public.credit_ledger_notes n where n.entry_id = e.id
                                     and n.reason is not null and n.actor_role in ('staff', 'center_admin')))::text)
     from public.credit_ledger e
     join public.visits vv on vv.id = e.visit_id and vv.membership_id = e.membership_id
     join public.orders o on o.visit_id = e.visit_id and o.kind = 'shake'
     join (select visit_id, count(*) as n from public.credit_ledger where entry_type = 'refund' group by visit_id) c
       on c.visit_id = e.visit_id
    where e.entry_type = 'refund'),
  'refunds=8 max_per_visit=1 on_cancelled_with_cancelled_shake=true with_debit=true notes_ok=true',
  'AC-10/AC-12 reconciliation: 8 refunds (seed + P4, P5, M2, P6, XA d6, XA d7, SM), at most 1 per visit, each on a cancelled visit with a cancelled shake and its −1 debit, each with a notes row; P1–P3 got none (no automatic refund)');

-- #################################################################################################################
-- PART 3 (A21a; reviewer N-1, N-2; Owner decision 11, Deviation D-13): reason trim = JS String.prototype.trim()
-- (spec M2 "Reason trim": pg_catalog.btrim(p_reason, <the 25 ECMAScript WhiteSpace + LineTerminator characters>))
-- and private.close_visit's distinct messages (spec close_visit steps 1–2). Appended after the P2.10 aggregates, so
-- their counts are unchanged. Keys 801–810. Visits used: v5:XA@A:y (stale active, XA), v4:M@A (active, 2026-12-01,
-- M), v35:P2 (staff-cancelled, not refunded), v5:XA2@A:now (active, tea preparing, XA2), v35:P1 (staff-cancelled,
-- not refunded), v4:T@A (active).
-- Red before A21a (CI db; old body: btrim(p_reason) trims spaces only; close_visit checks the visit first and
-- raises 'visit not active' for a bad reason too):
--   (e) the 3 whitespace-wrapped / whitespace-only reasons are accepted (ok / refund written, not reason_required),
--       and the guard line sees the writes;
--   (f) the stored notes / audit reasons keep the tab, newline and CR ("\t\n Member left \r\n");
--   (g) close_visit(<active visit>, 'served') raises 'close_visit: visit not active', not 'close_visit: invalid
--       reason'. Guards (ok before A21a too): the two (f) response lines and (g)'s ended-visit line.
-- #################################################################################################################

-- P3.1 (e) a reason of 2 visible characters wrapped in tab / LF / CR / U+00A0 / U+FEFF, or of whitespace only →
-- reason_required, nothing written (4)
select is(pg_temp.c35('S', 801, 'v5:XA@A:y', E'\t\n\r ﻿ab﻿ \r\n\t', false),
  pg_temp.err35('reason_required'),
  'A21a/N-1 cancel: ''ab'' wrapped in TAB, LF, CR, NBSP, ZWNBSP (JS trim → 2 chars) → reason_required');
select is(pg_temp.c35('S', 802, 'v4:M@A', E'\t\n\r  　﻿', true),
  pg_temp.err35('reason_required'),
  'A21a/N-1 cancel with refund: a reason of TAB, LF, CR, NBSP, LS, IDEOGRAPHIC SPACE, ZWNBSP only → reason_required');
select is(pg_temp.r35('CA', 803, 'v35:P2', E' ﻿\tab\n\r '),
  pg_temp.err35('reason_required'),
  'A21a/N-1 refund: ''ab'' wrapped in NBSP, ZWNBSP, TAB, LF, CR, PS (JS trim → 2 chars) → reason_required');
select is(pg_temp.row35('v5:XA@A:y') || ' | ' || pg_temp.row35('v4:M@A') || ' | ' || pg_temp.lg35('v35:P2', 803)
          || ' | ' || pg_temp.idem35('S', array[801, 802]) || ' ' || pg_temp.idem35('CA', array[803]),
  'tea=queued shake=locked visit=active/null ended=null audit=0 | '
  'tea=queued shake=locked visit=active/null ended=null audit=0 | '
  'refunds=0 rows=[] notes=[] balance=4 | rows=0 actions=none rows=0 actions=none',
  'A21a/N-1 whitespace-wrapped reasons (guard): nothing written, nothing stored');

-- P3.2 (f) E'\t\n Member left \r\n' → ok; the stored reason is exactly 'Member left' (4)
-- the reasons stored under key n: refund notes of the visit, then visit.cancelled / credit.refunded audit rows, as
-- JSON strings (so a kept tab / newline shows as \t / \n)
create function pg_temp.rs21(p_visit text, p_n int) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  select format('notes=%s audit=%s',
           coalesce((select string_agg(to_json(n.reason)::text, ',')
                       from public.credit_ledger_notes n join public.credit_ledger e on e.id = n.entry_id
                      where e.visit_id = pg_temp.fx(p_visit) and e.entry_type = 'refund'
                        and n.request_id = pg_temp.k35(p_n)), '<none>'),
           coalesce((select string_agg(to_json(a.reason)::text, ',')
                       from public.audit_events a
                      where a.action in ('visit.cancelled', 'credit.refunded') and a.request_id = pg_temp.k35(p_n)),
                    '<none>'))
    into v;
  return v;
end $$;
select is(pg_temp.c35('S', 804, 'v5:XA2@A:now', E'\t\n Member left \r\n', true),
  pg_temp.xc35('v5:XA2@A:now', 'cancelled', 'cancelled', true),
  'A21a/N-1 cancel with refund, reason E''\t\n Member left \r\n'' → ok (guard)');
select is(pg_temp.rs21('v5:XA2@A:now', 804), 'notes="Member left" audit="Member left"',
  'A21a/N-1 cancel with refund: credit_ledger_notes.reason and the visit.cancelled audit reason = ''Member left'' exactly');
select is(pg_temp.r35('CA', 805, 'v35:P1', E'\t\n Member left \r\n'), pg_temp.xr35('v35:P1'),
  'A21a/N-1 refund of an ended (staff-cancelled) visit, reason E''\t\n Member left \r\n'' → ok (guard)');
select is(pg_temp.rs21('v35:P1', 805), 'notes="Member left" audit="Member left"',
  'A21a/N-1 refund: credit_ledger_notes.reason and the credit.refunded audit reason = ''Member left'' exactly');

-- P3.3 (g) private.close_visit: a distinct message per fault (as the owner; always rolled back) (2)
create function pg_temp.cvx21(p_visit text, p_reason text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('role', 'none', true);
  begin
    perform private.close_visit(pg_temp.fx(p_visit), p_reason::public.visit_end_reason);
    raise exception 'cvx21 rollback' using errcode = 'WP021';
  exception
    when sqlstate 'WP021' then v := 'no error';
    when others then v := sqlstate || ' ' || sqlerrm;
  end;
  return v;
end $$;
select is(pg_temp.cvx21('v4:T@A', 'served'), 'P0001 close_visit: invalid reason',
  'A21a/N-2 owner close_visit(<active visit>, ''served'') → P0001 close_visit: invalid reason (reason checked first)');
select is(pg_temp.cvx21('v35:P3', 'staff_cancelled'), 'P0001 close_visit: visit not active',
  'A21a/N-2 owner close_visit(<ended visit>, ''staff_cancelled'') → P0001 close_visit: visit not active');

select * from finish();
rollback;
