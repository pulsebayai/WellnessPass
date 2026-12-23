-- 11-M2: queue workflow — order owner, ready state, start/step/takeover (11 spec "Data model changes" M2 Parts 1–6;
-- feature 11-queue-workflow, 11-A). Built over four steps (plan P-3): this file grows by insertion at the named part.
-- A3: Part 1 columns, Part 2 pre-check + backfill (fail closed, AC-24), Part 3 without orders_owner_shape, Part 4
-- orders_before_insert. A4: Part 5 tv_board + queue_staff_names, Part 6 staff_queue. A5 (cut-over): Part 3
-- orders_owner_shape, Part 4 orders_before_update + visit_state_check, Part 5 close_visit, queue_advance_order,
-- queue_start_order. A6: Part 5 queue_take_over_order. Every body below is the named source text verbatim plus only the edits the spec lists ([rebase]
-- R-1/R-2/R-4: 10's 20261222000002_shake_ice_orders.sql).
-- No sequence (A-37: nothing to revoke), no table/policy/column-grant change, no new advisory class.

-- Part 1 — columns (orders) -------------------------------------------------------------------------------------------
-- No column grant (authenticated SELECT on orders is table-level under RLS; spec Risk 9). Null for every existing row.
alter table public.orders add column ready_at timestamptz,
                          add column owner_id uuid,          -- no FK (as audit_events.actor_id); staff/centre_admin user
                          add column owner_since timestamptz;

-- Part 2 — pre-check and backfill (fail closed, AC-24) ----------------------------------------------------------------
-- The audit lookup uses audit_events_object (object_type, object_id). Prod holds no orders, so the backfill is empty there.
-- Pending trigger events (architect ruling A3, 23 Dec): the UPDATE queues deferred orders_state_consistent events; the
-- two set constraints lines fire them before the enable and every Part 3 DDL on orders (else 55006).
do $$ begin
  if exists (select 1 from public.orders o where o.state = 'preparing'
               and not exists (select 1 from public.audit_events a
                                where a.object_type = 'order' and a.object_id = o.id
                                  and a.action = 'order.advanced' and a.after->>'state' = 'preparing'
                                  and a.actor_id is not null)) then
    raise exception 'M2 refused: a preparing order has no start audit row (drain the queue first)' using errcode = '55000';
  end if;
  if exists (select 1 from (select (select a.actor_id from public.audit_events a
                                     where a.object_type = 'order' and a.object_id = o.id
                                       and a.action = 'order.advanced' and a.after->>'state' = 'preparing'
                                     order by a.occurred_at desc, a.id desc limit 1) as actor
                              from public.orders o where o.state = 'preparing') s
              group by s.actor having count(*) > 1) then
    raise exception 'M2 refused: a person holds more than one preparing order (drain the queue first)' using errcode = '55000';
  end if;
end $$;
alter table public.orders disable trigger orders_before_update;   -- same-state update; re-enabled below in this transaction
update public.orders o
   set owner_id = (select a.actor_id from public.audit_events a
                    where a.object_type = 'order' and a.object_id = o.id
                      and a.action = 'order.advanced' and a.after->>'state' = 'preparing'
                    order by a.occurred_at desc, a.id desc limit 1),
       owner_since = o.preparing_at
 where o.state = 'preparing';
set constraints public.orders_state_consistent immediate;        -- fire the queued checks now (55006 rule, below)
set constraints public.orders_state_consistent deferred;         -- back to the declared mode for the rest of the file
alter table public.orders enable trigger orders_before_update;

-- Part 3 — constraints and index --------------------------------------------------------------------------------------
-- orders_shape: 10's text (20261222000002) with 'ready' in both state lists. orders_owner_shape (A5, plan P-3) follows
-- the Part 2 backfill: every preparing row has an owner by then.
alter table public.orders drop constraint orders_shape;
alter table public.orders add constraint orders_shape check (case kind
    when 'tea' then temperature_id is not null and temperature_code is not null and temperature_label is not null
                    and ice_id is null and ice_code is null and ice_label is null
                    and state in ('queued','preparing','ready','served','completed','cancelled')
    when 'shake' then temperature_id is null and temperature_code is null and temperature_label is null and not surprise
                    and (ice_id is null) = (ice_code is null) and (ice_id is null) = (ice_label is null)
                    and state in ('locked','queued','preparing','ready','served','cancelled') end);
alter table public.orders drop constraint orders_preparing_time,
  add constraint orders_preparing_time check (state not in ('preparing', 'ready', 'served', 'completed') or preparing_at is not null);
alter table public.orders add constraint orders_ready_time check (state <> 'ready' or ready_at is not null);
alter table public.orders add constraint orders_owner_shape check (coalesce(case when state in ('locked', 'queued') then owner_id is null and owner_since is null when state in ('preparing', 'ready') then owner_id is not null and owner_since is not null else (owner_id is null) = (owner_since is null) end, false));
-- The M1 value is committed (own file). No other index: the FIFO read uses orders_center_queue.
create unique index orders_one_open_per_owner on public.orders (owner_id) where state in ('preparing', 'ready');

-- Part 4 — trigger functions ------------------------------------------------------------------------------------------
-- private.orders_before_insert: 10's body (20261222000002) plus the three 11 columns nulled beside the other timestamps.
-- Same name, trigger unchanged, EXECUTE revoked as before.
create or replace function private.orders_before_insert() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_item_kind public.menu_item_kind;
  v_temp_kind public.menu_item_kind;
  v_ice_kind public.menu_item_kind;
begin
  select mi.kind into v_item_kind from public.menu_items mi where mi.id = new.item_id and mi.center_id = new.center_id;
  if new.temperature_id is not null then
    select mi.kind into v_temp_kind from public.menu_items mi
     where mi.id = new.temperature_id and mi.center_id = new.center_id;
  end if;
  if new.ice_id is not null then
    select mi.kind into v_ice_kind from public.menu_items mi
     where mi.id = new.ice_id and mi.center_id = new.center_id;
  end if;
  if (new.kind = 'tea' and (v_item_kind is distinct from 'tea_flavor'
                            or (new.temperature_id is not null and v_temp_kind is distinct from 'tea_temperature')))
     or (new.kind = 'shake' and (v_item_kind is distinct from 'shake'
                                 or (new.ice_id is not null and v_ice_kind is distinct from 'shake_ice'))) then
    raise exception 'orders: item kind' using errcode = '23514';
  end if;
  if (new.kind = 'tea' and new.state <> 'queued') or (new.kind = 'shake' and new.state <> 'locked') then
    raise exception 'orders: initial state' using errcode = '23514';
  end if;
  -- 07-B: an order carries its visit's user (null for a guest visit).
  if exists (select 1 from public.visits v where v.id = new.visit_id and v.user_id is distinct from new.user_id) then
    raise exception 'orders: user does not match the visit' using errcode = '23514';
  end if;
  new.created_at := pg_catalog.now();
  new.state_changed_at := pg_catalog.now();
  if new.kind = 'tea' then
    new.queued_at := pg_catalog.now();
  else
    new.queued_at := null;
  end if;
  new.preparing_at := null;
  new.served_at := null;
  new.completed_at := null;
  new.cancelled_at := null;
  new.ready_at := null;
  new.owner_id := null;
  new.owner_since := null;
  return new;
end;
$$;
revoke execute on function private.orders_before_insert() from public, anon, authenticated, service_role;

-- private.orders_before_update: 10's body (20261222000002 Part 3, [rebase] R-3) with the spec edits (1)–(5): (1) the
-- identity tuples and message unchanged (ready_at, owner_id, owner_since are free columns); (2) edge table with ready
-- and the same-state takeover update (preparing/ready, non-null owner replaced by another non-null owner); (3) owner:
-- required on queued → preparing, unchanged on any other state change, owner_since set by the trigger only; (4) every
-- timestamp kept from old (incl. ready_at), the per-state stamp only on a state change (a takeover changes none);
-- (5) state_changed_at only on a state change. Same name, trigger unchanged, EXECUTE revoked as before.
create or replace function private.orders_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.visit_id, new.user_id, new.center_id, new.kind, new.item_id, new.item_code, new.item_label,
      new.temperature_id, new.temperature_code, new.temperature_label, new.ice_id, new.ice_code, new.ice_label,
      new.surprise, new.created_at)
     is distinct from
     (old.id, old.visit_id, old.user_id, old.center_id, old.kind, old.item_id, old.item_code, old.item_label,
      old.temperature_id, old.temperature_code, old.temperature_label, old.ice_id, old.ice_code, old.ice_label,
      old.surprise, old.created_at) then
    raise exception 'orders: only state, state_changed_at and queued_at may change' using errcode = '42501';
  end if;
  if new.state = old.state then
    if not (old.state in ('preparing', 'ready') and old.owner_id is not null and new.owner_id is not null
            and new.owner_id <> old.owner_id) then
      raise exception 'orders: invalid transition' using errcode = '23514';
    end if;
  elsif not coalesce((old.kind::text, old.state::text, new.state::text) in (
       ('tea','queued','preparing'), ('tea','preparing','ready'), ('tea','ready','served'), ('tea','served','completed'),
       ('tea','queued','cancelled'), ('tea','preparing','cancelled'), ('tea','ready','cancelled'),
       ('shake','locked','queued'), ('shake','queued','preparing'), ('shake','preparing','ready'), ('shake','ready','served'),
       ('shake','locked','cancelled'), ('shake','queued','cancelled'), ('shake','preparing','cancelled'),
       ('shake','ready','cancelled')), false) then
    raise exception 'orders: invalid transition' using errcode = '23514';
  end if;
  if old.state = 'queued' and new.state = 'preparing' then
    if new.owner_id is null then
      raise exception 'orders: owner required' using errcode = '23514';
    end if;
  elsif new.state <> old.state and new.owner_id is distinct from old.owner_id then
    raise exception 'orders: owner changes only at start or takeover' using errcode = '23514';
  end if;
  new.owner_since := case when new.owner_id is distinct from old.owner_id then pg_catalog.now() else old.owner_since end;
  new.queued_at := old.queued_at;
  new.preparing_at := old.preparing_at;
  new.ready_at := old.ready_at;
  new.served_at := old.served_at;
  new.completed_at := old.completed_at;
  new.cancelled_at := old.cancelled_at;
  if new.state <> old.state then
    case new.state
      when 'queued' then new.queued_at := pg_catalog.now();
      when 'preparing' then new.preparing_at := pg_catalog.now();
      when 'ready' then new.ready_at := pg_catalog.now();
      when 'served' then new.served_at := pg_catalog.now();
      when 'completed' then new.completed_at := pg_catalog.now();
      when 'cancelled' then new.cancelled_at := pg_catalog.now();
      else null;
    end case;
  end if;
  new.state_changed_at := case when new.state <> old.state then pg_catalog.now() else old.state_changed_at end;
  return new;
end;
$$;
revoke execute on function private.orders_before_update() from public, anon, authenticated, service_role;

-- private.visit_state_check: 05 body (20261210000001) with the spec's active branch (ready in the tea and the unlocked
-- shake states); completed and cancelled branches unchanged. Triggers unchanged.
create or replace function private.visit_state_check() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_id uuid;
  v_status public.visit_status;
  v_tea public.order_state;
  v_shake public.order_state;
begin
  -- spec: v_id := case tg_table_name when 'orders' then new.visit_id else new.id end (as IF: a CASE expression
  -- would resolve new.visit_id on a visits row too)
  if tg_table_name = 'orders' then
    v_id := new.visit_id;
  else
    v_id := new.id;
  end if;
  select v.status into v_status from public.visits v where v.id = v_id;
  select o.state into v_tea from public.orders o where o.visit_id = v_id and o.kind = 'tea';
  select o.state into v_shake from public.orders o where o.visit_id = v_id and o.kind = 'shake';
  if not coalesce(case v_status
       when 'active' then v_tea in ('queued','preparing','ready','served','completed')
                          and (v_tea <> 'completed' or v_shake in ('queued','preparing','ready'))
                          and (v_tea = 'completed' or v_shake = 'locked')
       when 'completed' then v_tea = 'completed' and v_shake = 'served'
       when 'cancelled' then v_tea in ('served', 'completed', 'cancelled') and v_shake = 'cancelled'
     end, false) then
    raise exception 'visits: state mismatch' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.visit_state_check() from public, anon, authenticated, service_role;

-- Part 5 — functions (definer, search_path '') ------------------------------------------------------------------------
-- A5: close_visit, queue_advance_order, queue_start_order; A6: queue_take_over_order (after queue_start_order, spec
-- order); A4: tv_board (new body) and private.queue_staff_names (new D-24 helper).
-- private.close_visit: 05 body (20261210000002) with ready in the cancel set (a preparing/ready order is cancelled and
-- keeps its owner as history, which frees the person: orders_one_open_per_owner covers open states only). Callers
-- unchanged. Grants restated (none).
create or replace function private.close_visit(p_visit_id uuid, p_reason public.visit_end_reason) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits%rowtype;
  v_tea_before public.order_state;
  v_shake_before public.order_state;
  v_tea_after public.order_state;
  v_shake_after public.order_state;
begin
  if p_reason is null or p_reason not in ('staff_cancelled', 'day_closed') then
    raise exception 'close_visit: invalid reason';
  end if;
  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  if not found or v_visit.status <> 'active' then
    raise exception 'close_visit: visit not active';
  end if;
  perform 1 from public.orders o where o.visit_id = p_visit_id order by o.kind for update;
  select o.state into v_tea_before from public.orders o where o.visit_id = p_visit_id and o.kind = 'tea';
  select o.state into v_shake_before from public.orders o where o.visit_id = p_visit_id and o.kind = 'shake';

  update public.orders set state = 'cancelled'
   where visit_id = p_visit_id and state in ('locked', 'queued', 'preparing', 'ready');
  update public.visits set status = 'cancelled', end_reason = p_reason where id = p_visit_id;

  select o.state into v_tea_after from public.orders o where o.visit_id = p_visit_id and o.kind = 'tea';
  select o.state into v_shake_after from public.orders o where o.visit_id = p_visit_id and o.kind = 'shake';
  return jsonb_build_object('tea_before', v_tea_before, 'shake_before', v_shake_before,
                            'tea_after', v_tea_after, 'shake_after', v_shake_after,
                            'token_no', v_visit.token_no, 'service_day', v_visit.service_day,
                            'center_id', v_visit.center_id);
end;
$$;
revoke execute on function private.close_visit(uuid, public.visit_end_reason)
  from public, anon, authenticated, service_role;

-- public.queue_advance_order ('step' in queue-action): same signature, attributes, idempotency action order.advance and
-- grants (service_role only). Changes to the 05 body: (3) edges tea preparing → ready → served → completed, shake
-- preparing → ready → served; anything else (queued included) → invalid_transition (not stored); (5) after the 05
-- locks and the state_changed check, a preparing/ready step by anyone but the order's owner → not_owner {tokenNo}
-- (stored; a noop needs no owner; tea served → completed is open to any staff/centre admin of the centre); audit
-- order.advanced after gains owner_id (the order's owner at the time, null for R1 rows); response gains ownerId (the
-- current owner while the order is preparing/ready, else null). Lock order unchanged (11 spec "Lock order").
create or replace function public.queue_advance_order(p_actor uuid, p_request_id uuid, p_request_hash text, p_order_id uuid,
                                                      p_expected_state public.order_state)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_order public.orders%rowtype;
  v_membership uuid;
  v_to public.order_state;
  v_active boolean;
  v_visit public.visits%rowtype;
  v_state public.order_state;
  v_owner uuid;
  v_tea public.order_state;
  v_shake public.order_state;
  v_unlocked boolean := false;
  v_completed boolean := false;
  v_role text;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_order_id is null or p_expected_state is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) PIN change pending (not stored)
  if private.user_pin_pending(p_actor) then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;

  -- (3) order (no lock), authZ, edge (not stored)
  select * into v_order from public.orders o where o.id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_order.center_id not in (select private.user_center_ids(p_actor, '{staff,center_admin}')) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  v_to := case
            when v_order.kind = 'tea' and p_expected_state = 'preparing' then 'ready'
            when v_order.kind = 'tea' and p_expected_state = 'ready' then 'served'
            when v_order.kind = 'tea' and p_expected_state = 'served' then 'completed'
            when v_order.kind = 'shake' and p_expected_state = 'preparing' then 'ready'
            when v_order.kind = 'shake' and p_expected_state = 'ready' then 'served'
          end::public.order_state;
  if v_to is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_transition');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'order.advance', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (membership → center → visit → orders), state-dependent codes (stored), mutation
  select v.membership_id into v_membership from public.visits v where v.id = v_order.visit_id;  -- immutable
  perform 1 from public.center_memberships m where m.id = v_membership for update;
  select c.is_active into v_active from public.centers c where c.id = v_order.center_id for share;
  select * into v_visit from public.visits v where v.id = v_order.visit_id for update;
  perform 1 from public.orders o where o.visit_id = v_order.visit_id order by o.kind for update;
  select o.state, o.owner_id into v_state, v_owner from public.orders o where o.id = p_order_id;

  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_visit.status <> 'active' then
    v_resp := jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', v_visit.status,
                                 'endReason', v_visit.end_reason);
  elsif v_state <> v_to and v_state <> p_expected_state then
    v_resp := jsonb_build_object('ok', false, 'code', 'state_changed', 'currentState', v_state,
                                 'tokenNo', v_visit.token_no, 'visitStatus', v_visit.status);
  elsif v_state = p_expected_state and p_expected_state in ('preparing', 'ready') and v_owner <> p_actor then
    v_resp := jsonb_build_object('ok', false, 'code', 'not_owner', 'tokenNo', v_visit.token_no);
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  if v_state <> v_to then
    update public.orders set state = v_to where id = p_order_id;
    if v_order.kind = 'tea' and v_to = 'completed' then
      update public.orders set state = 'queued' where visit_id = v_order.visit_id and kind = 'shake' and state = 'locked';
      v_unlocked := found;
    elsif v_order.kind = 'shake' and v_to = 'served' then
      update public.visits set status = 'completed', end_reason = 'served' where id = v_order.visit_id;
      v_completed := true;
    end if;

    -- (6) audit: the actor's one active role at this center; after.owner_id = the order's owner at the time
    select ra.role::text into v_role from public.role_assignments ra
     where ra.user_id = p_actor and ra.center_id = v_order.center_id and ra.revoked_at is null
       and ra.role in ('staff', 'center_admin');
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, v_role, 'order.advanced', 'order', p_order_id, v_order.center_id, null,
            jsonb_build_object('state', v_state),
            jsonb_build_object('state', v_to, 'kind', v_order.kind, 'visit_id', v_order.visit_id,
                               'token_no', v_visit.token_no, 'owner_id', v_owner, 'shake_unlocked', v_unlocked,
                               'visit_completed', v_completed),
            p_request_id);
  end if;

  -- (7) complete (current values after the write; a noop reports them unchanged)
  select o.state into v_tea from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'tea';
  select o.state into v_shake from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'shake';
  select v.status into v_visit.status from public.visits v where v.id = v_order.visit_id;
  select case when o.state in ('preparing', 'ready') then o.owner_id end into v_owner
    from public.orders o where o.id = p_order_id;
  v_resp := jsonb_build_object('ok', true, 'noop', v_state = v_to, 'orderId', p_order_id, 'kind', v_order.kind,
                               'state', v_to, 'visitId', v_order.visit_id, 'visitStatus', v_visit.status,
                               'tokenNo', v_visit.token_no, 'teaState', v_tea, 'shakeState', v_shake,
                               'ownerId', v_owner);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)
  from public, anon, authenticated;
grant execute on function public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)
  to service_role;

-- public.queue_start_order ('start' in queue-action; idempotency action order.start): the pick-up. Steps (0)–(7) as the
-- 05 functions. Stored codes after the claim, in this order: center_inactive; visit_not_active; X preparing and owned
-- by the actor → ok noop:true; X not queued → state_changed; the actor's open order (any centre) →
-- open_token_exists; X not the FIFO-first queued order of its centre, kind and current service day (tie-break
-- queued_at, token_no, id) → not_next. Then X → preparing with owner = actor; a concurrent start by the same actor
-- (orders_one_open_per_owner, unique_violation) → open_token_exists. One order.advanced audit row. Lock order:
-- idempotency key → membership FOR UPDATE (member visit only) → centre FOR SHARE → visit FOR UPDATE → orders FOR
-- UPDATE (tea, shake); the FIFO and open-order reads take no lock; no advisory lock.
create function public.queue_start_order(p_actor uuid, p_request_id uuid, p_request_hash text, p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_order public.orders%rowtype;
  v_membership uuid;
  v_active boolean;
  v_tz text;
  v_visit public.visits%rowtype;
  v_state public.order_state;
  v_owner uuid;
  v_o_token integer;
  v_o_kind public.order_kind;
  v_o_id uuid;
  v_o_center uuid;
  v_o_name text;
  v_first_id uuid;
  v_first_token integer;
  v_tea public.order_state;
  v_shake public.order_state;
  v_role text;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_order_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) PIN change pending (not stored)
  if private.user_pin_pending(p_actor) then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;

  -- (3) order (no lock), authZ (not stored)
  select * into v_order from public.orders o where o.id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_order.center_id not in (select private.user_center_ids(p_actor, '{staff,center_admin}')) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'order.start', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (membership → center → visit → orders), state-dependent codes (stored), mutation
  select v.membership_id into v_membership from public.visits v where v.id = v_order.visit_id;  -- immutable; null for a guest
  perform 1 from public.center_memberships m where m.id = v_membership for update;
  select c.is_active, c.timezone into v_active, v_tz from public.centers c where c.id = v_order.center_id for share;
  select * into v_visit from public.visits v where v.id = v_order.visit_id for update;
  perform 1 from public.orders o where o.visit_id = v_order.visit_id order by o.kind for update;
  select o.state, o.owner_id into v_state, v_owner from public.orders o where o.id = p_order_id;

  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_visit.status <> 'active' then
    v_resp := jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', v_visit.status,
                                 'endReason', v_visit.end_reason);
  elsif v_state = 'preparing' and v_owner = p_actor then
    select o.state into v_tea from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'tea';
    select o.state into v_shake from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'shake';
    v_resp := jsonb_build_object('ok', true, 'noop', true, 'orderId', p_order_id, 'kind', v_order.kind,
                                 'state', v_state, 'visitId', v_order.visit_id, 'visitStatus', v_visit.status,
                                 'tokenNo', v_visit.token_no, 'teaState', v_tea, 'shakeState', v_shake,
                                 'ownerId', v_owner);
  elsif v_state <> 'queued' then
    v_resp := jsonb_build_object('ok', false, 'code', 'state_changed', 'currentState', v_state,
                                 'tokenNo', v_visit.token_no, 'visitStatus', v_visit.status);
  else
    select v.token_no, o.kind, o.id, c.id, c.name into v_o_token, v_o_kind, v_o_id, v_o_center, v_o_name
      from public.orders o join public.visits v on v.id = o.visit_id join public.centers c on c.id = o.center_id
     where o.owner_id = p_actor and o.state in ('preparing', 'ready') limit 1;
    if found then
      v_resp := jsonb_build_object('ok', false, 'code', 'open_token_exists', 'tokenNo', v_o_token, 'kind', v_o_kind,
                                   'orderId', v_o_id, 'centerId', v_o_center, 'centerName', v_o_name);
    else
      select o.id, v.token_no into v_first_id, v_first_token
        from public.orders o join public.visits v on v.id = o.visit_id
       where o.center_id = v_order.center_id and o.kind = v_order.kind and o.state = 'queued'
         and v.service_day = private.service_day(v_tz, pg_catalog.now())
       order by o.queued_at, v.token_no, o.id limit 1;
      if v_first_id is distinct from p_order_id then
        v_resp := jsonb_build_object('ok', false, 'code', 'not_next', 'tokenNo', v_first_token);
      end if;
    end if;
  end if;
  if v_resp is null then
    begin
      update public.orders set state = 'preparing', owner_id = p_actor where id = p_order_id;
    exception when unique_violation then
      -- the caller's open order (the five keys null if it is not yet visible to this snapshot)
      select v.token_no, o.kind, o.id, c.id, c.name into v_o_token, v_o_kind, v_o_id, v_o_center, v_o_name
        from public.orders o join public.visits v on v.id = o.visit_id join public.centers c on c.id = o.center_id
       where o.owner_id = p_actor and o.state in ('preparing', 'ready') limit 1;
      v_resp := jsonb_build_object('ok', false, 'code', 'open_token_exists', 'tokenNo', v_o_token, 'kind', v_o_kind,
                                   'orderId', v_o_id, 'centerId', v_o_center, 'centerName', v_o_name);
    end;
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  -- (6) audit: the actor's one active role at this center
  select ra.role::text into v_role from public.role_assignments ra
   where ra.user_id = p_actor and ra.center_id = v_order.center_id and ra.revoked_at is null
     and ra.role in ('staff', 'center_admin');
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_role, 'order.advanced', 'order', p_order_id, v_order.center_id, null,
          jsonb_build_object('state', 'queued'),
          jsonb_build_object('state', 'preparing', 'kind', v_order.kind, 'visit_id', v_order.visit_id,
                             'token_no', v_visit.token_no, 'owner_id', p_actor, 'shake_unlocked', false,
                             'visit_completed', false),
          p_request_id);

  -- (7) complete
  select o.state into v_tea from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'tea';
  select o.state into v_shake from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'shake';
  v_resp := jsonb_build_object('ok', true, 'noop', false, 'orderId', p_order_id, 'kind', v_order.kind,
                               'state', 'preparing', 'visitId', v_order.visit_id, 'visitStatus', v_visit.status,
                               'tokenNo', v_visit.token_no, 'teaState', v_tea, 'shakeState', v_shake,
                               'ownerId', p_actor);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.queue_start_order(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.queue_start_order(uuid, uuid, text, uuid) to service_role;

-- public.queue_take_over_order ('takeover' in queue-action; idempotency action order.takeover): steps (0)–(4) as start
-- (a null p_expected_owner → invalid_request). Stored codes after the claim, in this order: center_inactive;
-- visit_not_active; X not preparing/ready → state_changed; X owned by the actor → ok noop:true; owner ≠
-- p_expected_owner → owner_changed {tokenNo, currentState}; the actor's other open order → open_token_exists. Then
-- owner → actor (state and timestamps unchanged; owner_since by the trigger); a concurrent open order of the same
-- actor (orders_one_open_per_owner, unique_violation) → open_token_exists. One order.taken_over audit row (ids only,
-- reason null). Lock order as start: idempotency key → membership FOR UPDATE (member visit only) → centre FOR SHARE →
-- visit FOR UPDATE → orders FOR UPDATE (tea, shake); the open-order read takes no lock; no advisory lock.
create function public.queue_take_over_order(p_actor uuid, p_request_id uuid, p_request_hash text, p_order_id uuid,
                                             p_expected_owner uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_order public.orders%rowtype;
  v_membership uuid;
  v_active boolean;
  v_visit public.visits%rowtype;
  v_state public.order_state;
  v_owner uuid;
  v_o_token integer;
  v_o_kind public.order_kind;
  v_o_id uuid;
  v_o_center uuid;
  v_o_name text;
  v_role text;
begin
  -- (0) request shape (not stored)
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
     or p_order_id is null or p_expected_owner is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) PIN change pending (not stored)
  if private.user_pin_pending(p_actor) then
    return jsonb_build_object('ok', false, 'code', 'pin_change_required');
  end if;

  -- (3) order (no lock), authZ (not stored)
  select * into v_order from public.orders o where o.id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_order.center_id not in (select private.user_center_ids(p_actor, '{staff,center_admin}')) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'order.takeover', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks (membership → center → visit → orders), state-dependent codes (stored), mutation
  select v.membership_id into v_membership from public.visits v where v.id = v_order.visit_id;  -- immutable; null for a guest
  perform 1 from public.center_memberships m where m.id = v_membership for update;
  select c.is_active into v_active from public.centers c where c.id = v_order.center_id for share;
  select * into v_visit from public.visits v where v.id = v_order.visit_id for update;
  perform 1 from public.orders o where o.visit_id = v_order.visit_id order by o.kind for update;
  select o.state, o.owner_id into v_state, v_owner from public.orders o where o.id = p_order_id;

  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_visit.status <> 'active' then
    v_resp := jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', v_visit.status,
                                 'endReason', v_visit.end_reason);
  elsif v_state not in ('preparing', 'ready') then
    v_resp := jsonb_build_object('ok', false, 'code', 'state_changed', 'currentState', v_state,
                                 'tokenNo', v_visit.token_no, 'visitStatus', v_visit.status);
  elsif v_owner = p_actor then
    v_resp := jsonb_build_object('ok', true, 'noop', true, 'orderId', p_order_id, 'kind', v_order.kind,
                                 'state', v_state, 'visitId', v_order.visit_id, 'tokenNo', v_visit.token_no,
                                 'ownerId', v_owner);
  elsif v_owner is distinct from p_expected_owner then
    v_resp := jsonb_build_object('ok', false, 'code', 'owner_changed', 'tokenNo', v_visit.token_no,
                                 'currentState', v_state);
  else
    select v.token_no, o.kind, o.id, c.id, c.name into v_o_token, v_o_kind, v_o_id, v_o_center, v_o_name
      from public.orders o join public.visits v on v.id = o.visit_id join public.centers c on c.id = o.center_id
     where o.owner_id = p_actor and o.state in ('preparing', 'ready') and o.id <> p_order_id limit 1;
    if found then
      v_resp := jsonb_build_object('ok', false, 'code', 'open_token_exists', 'tokenNo', v_o_token, 'kind', v_o_kind,
                                   'orderId', v_o_id, 'centerId', v_o_center, 'centerName', v_o_name);
    end if;
  end if;
  if v_resp is null then
    begin
      update public.orders set owner_id = p_actor where id = p_order_id;
    exception when unique_violation then
      -- the caller's open order (the five keys null if it is not yet visible to this snapshot)
      select v.token_no, o.kind, o.id, c.id, c.name into v_o_token, v_o_kind, v_o_id, v_o_center, v_o_name
        from public.orders o join public.visits v on v.id = o.visit_id join public.centers c on c.id = o.center_id
       where o.owner_id = p_actor and o.state in ('preparing', 'ready') limit 1;
      v_resp := jsonb_build_object('ok', false, 'code', 'open_token_exists', 'tokenNo', v_o_token, 'kind', v_o_kind,
                                   'orderId', v_o_id, 'centerId', v_o_center, 'centerName', v_o_name);
    end;
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  -- (6) audit: the actor's one active role at this center; ids only, no reason
  select ra.role::text into v_role from public.role_assignments ra
   where ra.user_id = p_actor and ra.center_id = v_order.center_id and ra.revoked_at is null
     and ra.role in ('staff', 'center_admin');
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, v_role, 'order.taken_over', 'order', p_order_id, v_order.center_id, null,
          jsonb_build_object('owner_id', v_owner, 'state', v_state),
          jsonb_build_object('owner_id', p_actor, 'state', v_state, 'kind', v_order.kind, 'visit_id', v_order.visit_id,
                             'token_no', v_visit.token_no),
          p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'noop', false, 'orderId', p_order_id, 'kind', v_order.kind,
                               'state', v_state, 'visitId', v_order.visit_id, 'tokenNo', v_visit.token_no,
                               'ownerId', p_actor);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.queue_take_over_order(uuid, uuid, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.queue_take_over_order(uuid, uuid, text, uuid, uuid) to service_role;

-- public.tv_board: same signature and return columns; open orders only (queued/preparing/ready), ready rows first; no
-- served rows, so it no longer reads platform_settings. ACL restated exactly as 06 M1 (20261211000002).
create or replace function public.tv_board(p_center_slug text)
returns table (token_no integer, kind public.order_kind, state public.order_state, queued_at timestamptz,
               state_changed_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select v.token_no, o.kind, o.state, o.queued_at, o.state_changed_at
    from public.centers c join public.visits v on v.center_id = c.id join public.orders o on o.visit_id = v.id
   where c.slug = p_center_slug and c.is_active
     and v.service_day = private.service_day(c.timezone, pg_catalog.now())
     and v.status <> 'cancelled'
     and o.state in ('queued', 'preparing', 'ready')
   order by (o.state <> 'ready'), o.kind, o.queued_at, v.token_no
   limit 200
$$;
revoke execute on function public.tv_board(text) from public, authenticated;
grant execute on function public.tv_board(text) to anon, service_role;

-- private.queue_staff_names: D-24 helper; runs as the caller inside the security_invoker staff_queue view and answers
-- only for active staff/centre admins of the caller's staff centres (array-form centre filter, #82; my_center_ids
-- carries session_live and the pending-PIN gate, D-34).
create function private.queue_staff_names()
returns table (user_id uuid, display_name text)
language sql stable security definer set search_path = '' rows 20 as $$
  select p.id, p.display_name from public.profiles p
   where p.id in (select ra.user_id from public.role_assignments ra
                   where ra.revoked_at is null and ra.role in ('staff', 'center_admin')
                     and ra.center_id = any (array(select private.my_center_ids('{staff,center_admin}'))))
$$;
revoke execute on function private.queue_staff_names() from public, anon, authenticated;
grant execute on function private.queue_staff_names() to authenticated, service_role;

-- Part 6 — view staff_queue -------------------------------------------------------------------------------------------
-- 07-B text + 10's ice_label (20261222000002 Part 7, [rebase] R-4) verbatim, then the 14 11 columns appended and the
-- two left joins on the staff-name helper; security_invoker and grants restated. staff_unserved_visits, my_visits,
-- console_audit_events unchanged.
create or replace view public.staff_queue with (security_invoker = true) as
with n as (select * from private.queue_staff_names())
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       x.member_name as member_name,
       coalesce(v.user_id = (select auth.uid()), false) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       coalesce(x.refunded, false) as refunded,
       v.kind as visit_kind,
       s.ice_label as ice_label,
       t.preparing_at as tea_preparing_at, t.ready_at as tea_ready_at, t.served_at as tea_served_at,
       case when t.state in ('preparing','ready') then t.owner_id end as tea_owner_id,
       case when t.state in ('preparing','ready') then tn.display_name end as tea_owner_name,
       coalesce(t.state in ('preparing','ready') and t.owner_id = (select auth.uid()), false) as tea_is_mine,
       case when t.state in ('preparing','ready') then t.owner_since end as tea_owner_since,
       s.preparing_at as shake_preparing_at, s.ready_at as shake_ready_at, s.served_at as shake_served_at,
       case when s.state in ('preparing','ready') then s.owner_id end as shake_owner_id,
       case when s.state in ('preparing','ready') then sn.display_name end as shake_owner_name,
       coalesce(s.state in ('preparing','ready') and s.owner_id = (select auth.uid()), false) as shake_is_mine,
       case when s.state in ('preparing','ready') then s.owner_since end as shake_owner_since
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
  left join private.queue_visit_extras(false) x on x.visit_id = v.id
  left join n tn on tn.user_id = t.owner_id
  left join n sn on sn.user_id = s.owner_id
 where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
   and v.service_day = (pg_catalog.now() at time zone c.timezone)::date;

revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;
