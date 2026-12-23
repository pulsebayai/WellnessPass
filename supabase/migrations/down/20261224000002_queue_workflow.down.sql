-- Rollback for 11-M2 20261224000002_queue_workflow (dev/staging only; never prod: not promoted). Run before
-- 20261224000001.down. Spec 11 "Down scripts" M2.down. One-way once an environment holds 11 data (05 F1): the guard
-- refuses (55000) and the fix is forward. Grows with M2 (plan AR-3): A3 reverses Parts 1, 3 (subset) and 4
-- (orders_before_insert); A4 reverses Part 6 (staff_queue) and Part 5 (queue_staff_names, tv_board); A5 reverses Part 5
-- (queue_start_order, queue_advance_order, close_visit), Part 4 (orders_before_update, visit_state_check) and Part 3
-- (orders_owner_shape); A6 drops Part 5 queue_take_over_order. Never deletes a row; the Part 2 backfill values go with the dropped columns.

-- 1. guard
do $$ begin
  if exists (select 1 from public.orders where ready_at is not null)
     or exists (select 1 from public.audit_events
                 where action in ('order.taken_over') or (action = 'order.advanced' and after ? 'owner_id')) then
    raise exception 'M2 down refused: 11 data exists (one-way; fix forward)' using errcode = '55000';
  end if;
end $$;

-- 2a. staff_queue: drop and recreate 10's text verbatim (20261222000002 Part 7; create or replace cannot remove a
-- column; no object depends on the view). It must go before the helper and the columns it reads.
drop view public.staff_queue;
create or replace view public.staff_queue with (security_invoker = true) as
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
       s.ice_label as ice_label
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
  left join private.queue_visit_extras(false) x on x.visit_id = v.id
 where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
   and v.service_day = (pg_catalog.now() at time zone c.timezone)::date;
revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;

-- 2b. drop the 11 helper (after the view that read it).
drop function private.queue_staff_names();

-- 2c. tv_board: 05 body verbatim (20261210000002) + 06 ACL (20261211000002).
create or replace function public.tv_board(p_center_slug text)
returns table (token_no integer, kind public.order_kind, state public.order_state, queued_at timestamptz,
               state_changed_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select v.token_no, o.kind, o.state, o.queued_at, o.state_changed_at
    from public.centers c
    join public.visits v on v.center_id = c.id
    join public.orders o on o.visit_id = v.id
   where c.slug = p_center_slug
     and c.is_active
     and v.service_day = private.service_day(c.timezone, pg_catalog.now())
     and v.status <> 'cancelled'
     and (o.state in ('queued', 'preparing')
          or (o.state = 'served'
              and o.served_at > pg_catalog.now() - pg_catalog.make_interval(secs => coalesce(
                    (select s.tv_served_linger_s from public.platform_settings s), 60)::double precision)))
   order by (o.state = 'served'), o.kind, o.queued_at, v.token_no
   limit 200
$$;
revoke execute on function public.tv_board(text) from public, authenticated;
grant execute on function public.tv_board(text) to anon, service_role;

-- 2d. A5 (cut-over): drop queue_start_order; queue_advance_order, close_visit and visit_state_check → 05 bodies verbatim
-- (20261210000002, 20261210000001), orders_before_update → 10's body verbatim (20261222000002 Part 3; spec erratum F-3:
-- 10's, not 05's). ACLs restated as in their sources. orders_owner_shape is dropped in step 3.
drop function public.queue_take_over_order(uuid, uuid, text, uuid, uuid);  -- A6
drop function public.queue_start_order(uuid, uuid, text, uuid);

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
            when v_order.kind = 'tea' and p_expected_state = 'queued' then 'preparing'
            when v_order.kind = 'tea' and p_expected_state = 'preparing' then 'served'
            when v_order.kind = 'tea' and p_expected_state = 'served' then 'completed'
            when v_order.kind = 'shake' and p_expected_state = 'queued' then 'preparing'
            when v_order.kind = 'shake' and p_expected_state = 'preparing' then 'served'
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
  select o.state into v_state from public.orders o where o.id = p_order_id;

  if not coalesce(v_active, false) then
    v_resp := jsonb_build_object('ok', false, 'code', 'center_inactive');
  elsif v_visit.status <> 'active' then
    v_resp := jsonb_build_object('ok', false, 'code', 'visit_not_active', 'visitStatus', v_visit.status,
                                 'endReason', v_visit.end_reason);
  elsif v_state <> v_to and v_state <> p_expected_state then
    v_resp := jsonb_build_object('ok', false, 'code', 'state_changed', 'currentState', v_state,
                                 'tokenNo', v_visit.token_no, 'visitStatus', v_visit.status);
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

    -- (6) audit: the actor's one active role at this center
    select ra.role::text into v_role from public.role_assignments ra
     where ra.user_id = p_actor and ra.center_id = v_order.center_id and ra.revoked_at is null
       and ra.role in ('staff', 'center_admin');
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, v_role, 'order.advanced', 'order', p_order_id, v_order.center_id, null,
            jsonb_build_object('state', v_state),
            jsonb_build_object('state', v_to, 'kind', v_order.kind, 'visit_id', v_order.visit_id,
                               'token_no', v_visit.token_no, 'shake_unlocked', v_unlocked,
                               'visit_completed', v_completed),
            p_request_id);
  end if;

  -- (7) complete (current values after the write; a noop reports them unchanged)
  select o.state into v_tea from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'tea';
  select o.state into v_shake from public.orders o where o.visit_id = v_order.visit_id and o.kind = 'shake';
  select v.status into v_visit.status from public.visits v where v.id = v_order.visit_id;
  v_resp := jsonb_build_object('ok', true, 'noop', v_state = v_to, 'orderId', p_order_id, 'kind', v_order.kind,
                               'state', v_to, 'visitId', v_order.visit_id, 'visitStatus', v_visit.status,
                               'tokenNo', v_visit.token_no, 'teaState', v_tea, 'shakeState', v_shake);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)
  from public, anon, authenticated;
grant execute on function public.queue_advance_order(uuid, uuid, text, uuid, public.order_state)
  to service_role;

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
   where visit_id = p_visit_id and state in ('locked', 'queued', 'preparing');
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
       when 'active' then v_tea in ('queued', 'preparing', 'served', 'completed')
                          and (v_tea <> 'completed' or v_shake in ('queued', 'preparing'))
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
  if not coalesce((old.kind::text, old.state::text, new.state::text) in (
       ('tea', 'queued', 'preparing'), ('tea', 'preparing', 'served'), ('tea', 'served', 'completed'),
       ('tea', 'queued', 'cancelled'), ('tea', 'preparing', 'cancelled'),
       ('shake', 'locked', 'queued'), ('shake', 'queued', 'preparing'), ('shake', 'preparing', 'served'),
       ('shake', 'locked', 'cancelled'), ('shake', 'queued', 'cancelled'), ('shake', 'preparing', 'cancelled')),
     false) then
    raise exception 'orders: invalid transition' using errcode = '23514';
  end if;
  new.queued_at := old.queued_at;
  new.preparing_at := old.preparing_at;
  new.served_at := old.served_at;
  new.completed_at := old.completed_at;
  new.cancelled_at := old.cancelled_at;
  case new.state
    when 'queued' then new.queued_at := pg_catalog.now();
    when 'preparing' then new.preparing_at := pg_catalog.now();
    when 'served' then new.served_at := pg_catalog.now();
    when 'completed' then new.completed_at := pg_catalog.now();
    when 'cancelled' then new.cancelled_at := pg_catalog.now();
    else null;
  end case;
  new.state_changed_at := pg_catalog.now();
  return new;
end;
$$;
revoke execute on function private.orders_before_update() from public, anon, authenticated, service_role;

-- 2. orders_before_insert (10 verbatim, from 20261222000002):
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
  return new;
end;
$$;
revoke execute on function private.orders_before_insert() from public, anon, authenticated, service_role;

-- 3. index and constraints; orders_preparing_time (05 text, from 20261210000001) and orders_shape (10 text, from
-- 20261222000002) restored.
drop index public.orders_one_open_per_owner;
alter table public.orders drop constraint orders_owner_shape;
alter table public.orders drop constraint orders_ready_time;
alter table public.orders drop constraint orders_preparing_time,
  add constraint orders_preparing_time check (state not in ('preparing', 'served', 'completed') or preparing_at is not null);
alter table public.orders drop constraint orders_shape;
alter table public.orders add constraint orders_shape check (case kind
    when 'tea' then temperature_id is not null and temperature_code is not null and temperature_label is not null
                    and ice_id is null and ice_code is null and ice_label is null
                    and state in ('queued','preparing','served','completed','cancelled')
    when 'shake' then temperature_id is null and temperature_code is null and temperature_label is null and not surprise
                    and (ice_id is null) = (ice_code is null) and (ice_id is null) = (ice_label is null)
                    and state in ('locked','queued','preparing','served','cancelled') end);

-- 4. columns
alter table public.orders drop column owner_since, drop column owner_id, drop column ready_at;
