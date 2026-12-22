-- 11-M2: queue workflow — order owner, ready state, start/step/takeover (11 spec "Data model changes" M2 Parts 1–6;
-- feature 11-queue-workflow, 11-A). Built over four steps (plan P-3): this file grows by insertion at the named part.
-- A3 (this text): Part 1 columns, Part 2 pre-check + backfill (fail closed, AC-24), Part 3 without orders_owner_shape
-- (lands with the cut-over at A5), Part 4 orders_before_insert only. Every body below is the named source text verbatim
-- plus only the edits the spec lists ([rebase] R-1/R-2: 10's 20261222000002_shake_ice_orders.sql).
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
