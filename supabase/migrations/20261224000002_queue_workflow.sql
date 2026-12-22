-- 11-M2: queue workflow — order owner, ready state, start/step/takeover (11 spec "Data model changes" M2 Parts 1–6;
-- feature 11-queue-workflow, 11-A). Built over four steps (plan P-3): this file grows by insertion at the named part.
-- A3: Part 1 columns, Part 2 pre-check + backfill (fail closed, AC-24), Part 3 without orders_owner_shape
-- (lands with the cut-over at A5), Part 4 orders_before_insert only. A4: Part 5 tv_board + queue_staff_names, Part 6
-- staff_queue. Every body below is the named source text verbatim plus only the edits the spec lists ([rebase]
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
-- orders_shape: 10's text (20261222000002) with 'ready' in both state lists. orders_owner_shape lands at A5 (plan P-3).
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
-- The M1 value is committed (own file). No other index: the FIFO read uses orders_center_queue.
create unique index orders_one_open_per_owner on public.orders (owner_id) where state in ('preparing', 'ready');

-- Part 4 — trigger functions ------------------------------------------------------------------------------------------
-- private.orders_before_insert: 10's body (20261222000002) plus the three 11 columns nulled beside the other timestamps.
-- (orders_before_update lands at A5.) Same name, trigger unchanged, EXECUTE revoked as before.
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

-- Part 5 — functions (definer, search_path '') ------------------------------------------------------------------------
-- A4: tv_board (new body) and private.queue_staff_names (new D-24 helper). close_visit, queue_advance_order,
-- queue_start_order (A5) and queue_take_over_order (A6) are inserted above these when they land (spec order).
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
