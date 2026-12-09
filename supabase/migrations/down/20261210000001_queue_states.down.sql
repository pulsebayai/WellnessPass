-- Rollback for M1 20261210000001_queue_states (dev/staging only; never prod: not promoted). Run after
-- 20261210000002.down. Spec: Data model → Down scripts.
-- Grown per step (architect I-4): after each step this file equals the spec "Down scripts" text with the statements
-- for objects that do not exist yet removed; each step inserts its statements at their place in the spec order.
-- A4 part: state-check triggers and function dropped; the three 04 trigger functions restored verbatim (from
-- 20261206000001); order constraints and timestamps dropped and
-- orders_queued_time re-added `not valid`; visits end_reason, its CHECK and index dropped; the enum dropped.
-- Closed visits and visit.* audit rows stay (append-only; valid under the 04 shape: visits status/ended_at).

-- triggers:
drop trigger orders_state_consistent on public.orders;
drop trigger visits_state_consistent on public.visits;
drop function private.visit_state_check();

-- trigger functions (verbatim from 20261206000001):
create or replace function private.orders_before_insert() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_item_kind public.menu_item_kind;
  v_temp_kind public.menu_item_kind;
begin
  select mi.kind into v_item_kind from public.menu_items mi where mi.id = new.item_id and mi.center_id = new.center_id;
  if new.temperature_id is not null then
    select mi.kind into v_temp_kind from public.menu_items mi
     where mi.id = new.temperature_id and mi.center_id = new.center_id;
  end if;
  if (new.kind = 'tea' and (v_item_kind is distinct from 'tea_flavor'
                            or (new.temperature_id is not null and v_temp_kind is distinct from 'tea_temperature')))
     or (new.kind = 'shake' and v_item_kind is distinct from 'shake') then
    raise exception 'orders: item kind' using errcode = '23514';
  end if;
  if (new.kind = 'tea' and new.state <> 'queued') or (new.kind = 'shake' and new.state <> 'locked') then
    raise exception 'orders: initial state' using errcode = '23514';
  end if;
  new.created_at := pg_catalog.now();
  new.state_changed_at := pg_catalog.now();
  if new.kind = 'tea' then
    new.queued_at := pg_catalog.now();
  else
    new.queued_at := null;
  end if;
  return new;
end;
$$;
revoke execute on function private.orders_before_insert() from public, anon, authenticated;

create or replace function private.orders_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.visit_id, new.user_id, new.center_id, new.kind, new.item_id, new.item_code, new.item_label,
      new.temperature_id, new.temperature_code, new.temperature_label, new.surprise, new.created_at)
     is distinct from
     (old.id, old.visit_id, old.user_id, old.center_id, old.kind, old.item_id, old.item_code, old.item_label,
      old.temperature_id, old.temperature_code, old.temperature_label, old.surprise, old.created_at) then
    raise exception 'orders: only state, state_changed_at and queued_at may change' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.orders_before_update() from public, anon, authenticated;

create or replace function private.visits_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.membership_id, new.user_id, new.center_id, new.service_day, new.token_no, new.accepted_at,
      new.scan_to_submit_ms, new.request_id)
     is distinct from
     (old.id, old.membership_id, old.user_id, old.center_id, old.service_day, old.token_no, old.accepted_at,
      old.scan_to_submit_ms, old.request_id) then
    raise exception 'visits: only status and ended_at may change' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.visits_before_update() from public, anon, authenticated;

-- orders (cancelled-from-locked shakes may exist, so orders_queued_time comes back `not valid`):
alter table public.orders
  drop constraint orders_queued_time,
  drop constraint orders_locked_unqueued,
  drop constraint orders_preparing_time,
  drop constraint orders_served_time,
  drop constraint orders_completed_time,
  drop constraint orders_cancelled_time;
alter table public.orders drop column preparing_at, drop column served_at, drop column completed_at,
  drop column cancelled_at;
alter table public.orders add constraint orders_queued_time check (state = 'locked' or queued_at is not null) not valid;

-- visits:
alter table public.visits drop constraint visits_end_reason;
drop index public.visits_center_cancelled;
alter table public.visits drop column end_reason;
drop type public.visit_end_reason;
