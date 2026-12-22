-- Rollback for 11-M2 20261224000002_queue_workflow (dev/staging only; never prod: not promoted). Run before
-- 20261224000001.down. Spec 11 "Down scripts" M2.down. One-way once an environment holds 11 data (05 F1): the guard
-- refuses (55000) and the fix is forward. Grows with M2 (plan AR-3): A3 reverses Parts 1, 3 (subset) and 4
-- (orders_before_insert); A4 reverses Part 6 (staff_queue) and Part 5 (queue_staff_names, tv_board). Never deletes a
-- row; the Part 2 backfill values go with the dropped columns.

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
