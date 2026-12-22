-- Rollback for 11-M2 20261224000002_queue_workflow (dev/staging only; never prod: not promoted). Run before
-- 20261224000001.down. Spec 11 "Down scripts" M2.down. One-way once an environment holds 11 data (05 F1): the guard
-- refuses (55000) and the fix is forward. Grows with M2 (plan AR-3): A3 reverses Parts 1, 3 (subset) and 4
-- (orders_before_insert). Never deletes a row; the Part 2 backfill values go with the dropped columns.

-- 1. guard
do $$ begin
  if exists (select 1 from public.orders where ready_at is not null)
     or exists (select 1 from public.audit_events
                 where action in ('order.taken_over') or (action = 'order.advanced' and after ? 'owner_id')) then
    raise exception 'M2 down refused: 11 data exists (one-way; fix forward)' using errcode = '55000';
  end if;
end $$;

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
