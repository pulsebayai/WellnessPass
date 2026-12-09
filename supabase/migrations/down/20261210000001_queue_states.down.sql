-- Rollback for M1 20261210000001_queue_states (dev/staging only; never prod: not promoted). Run after
-- 20261210000002.down. Spec: Data model → Down scripts.
-- Grown per step (architect I-4): after each step this file equals the spec "Down scripts" text with the statements
-- for objects that do not exist yet removed; each step inserts its statements at their place in the spec order.
-- A4 part: state-check triggers and function dropped; the three 04 trigger functions restored verbatim (from
-- 20261206000001); order constraints and timestamps dropped and
-- orders_queued_time re-added `not valid`; visits end_reason, its CHECK and index dropped; the enum dropped.
-- A5 part: refund constraint trigger and function dropped; credit_ledger_reserved_types restored verbatim (from
-- 20261206000001); refund index dropped; credit_ledger_shape restored to the 04 form; audit_reason_required restored
-- to the 03 form (from 20261204000001).
-- Closed visits, refund rows and visit.* / credit.refunded audit rows stay (append-only; valid under the 04 shape:
-- refund quantity > 0, visits status/ended_at; the 03 audit form does not list the two 05 actions).

-- triggers:
drop trigger credit_ledger_refund_complete on public.credit_ledger;
drop function private.credit_ledger_refund_complete();
drop trigger orders_state_consistent on public.orders;
drop trigger visits_state_consistent on public.visits;
drop function private.visit_state_check();

-- trigger functions (verbatim from 20261206000001):
create or replace function private.credit_ledger_reserved_types() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.entry_type = 'refund' then
    raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
  end if;
  if new.entry_type = 'debit' then
    if new.visit_id is null
       or new.quantity <> -1
       or not exists (
         select 1
           from public.visits v
           join public.center_memberships m on m.id = v.membership_id
           join public.centers c on c.id = v.center_id
          where v.id = new.visit_id
            and v.membership_id = new.membership_id
            and v.status = 'active'
            and v.accepted_at = pg_catalog.now()
            and m.status = 'active'
            and c.is_active) then
      raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function private.credit_ledger_reserved_types() from public, anon, authenticated;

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

-- ledger (refund rows stay; valid under the 04 shape: refund quantity > 0):
drop index public.credit_ledger_one_refund_per_visit;
alter table public.credit_ledger drop constraint credit_ledger_shape, add constraint credit_ledger_shape check (case entry_type
  when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null and visit_id is null
  when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null and visit_id is null
  when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'debit' then quantity < 0
  when 'refund' then quantity > 0 end);

-- audit (03 form; visit.cancelled / credit.refunded rows stay):
alter table public.audit_events
  drop constraint audit_reason_required,
  add constraint audit_reason_required check (
    action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                   'member.paused','member.resumed','credit.opening_balance','credit.voided') or reason is not null);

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
