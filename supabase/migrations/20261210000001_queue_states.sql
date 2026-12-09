-- M1 queue states (feature 05-staff-queue, schema lock held by 05). Spec: Data model → M1.
-- Grown in place across A4–A7 (plan Migrations table; architect N-6: never `db push`ed to a persistent DB before A21).
-- Part 1 (step A4): enum visit_end_reason + USAGE; visits.end_reason + visits_end_reason + visits_center_cancelled;
-- order timestamps preparing_at/served_at/completed_at/cancelled_at + the six order constraints (D-58);
-- the order/visit state machine: orders_before_insert,
-- orders_before_update, visits_before_update create-or-replaced, new private.visit_state_check behind the deferred
-- constraint triggers orders_state_consistent / visits_state_consistent (AC-13, AC-2 backstop).
-- Part 2 (step A5): credit_ledger_one_refund_per_visit; credit_ledger_shape (refund form, coalesce fail closed);
-- audit_reason_required + visit.cancelled / credit.refunded (plan D-9); credit_ledger_reserved_types refund branch
-- (create or replace); new private.credit_ledger_refund_complete behind the deferred constraint trigger
-- credit_ledger_refund_complete (AC-12, D-55).
-- Part 3 (step A6): the three select policies dropped and recreated with the staff/center_admin and platform-admin
-- branches; D-24 helpers private.queue_member_name / private.visit_refunded; security_invoker views staff_queue and
-- staff_unserved_visits; my_visits create-or-replaced with 4 appended columns (C-1); view grants (AC-17, AC-18,
-- AC-20; D-56).
-- Part 4 (step A7): platform_settings (single row, CHECK bounds, defaults, RLS + select policy, column grant) and
-- private.platform_settings_guard behind a row trigger and a TRUNCATE trigger (AC-19b; D-59). Its only writer,
-- public.admin_set_platform_settings, is in M2.
-- No data is rewritten: 04 wrote only active visits, tea queued with queued_at and shake locked with null queued_at,
-- so every existing row satisfies the new constraints.
-- No sequences (A-37: nothing to revoke).

create type public.visit_end_reason as enum ('served', 'staff_cancelled', 'day_closed');
grant usage on type public.visit_end_reason to authenticated, service_role;

alter table public.visits add column end_reason public.visit_end_reason;
alter table public.visits add constraint visits_end_reason check (coalesce(case status   -- A4 amendment: NULL fails
  when 'active' then end_reason is null
  when 'completed' then end_reason = 'served'
  when 'cancelled' then end_reason in ('staff_cancelled', 'day_closed') end, false));
create index visits_center_cancelled on public.visits (center_id, service_day desc) where status = 'cancelled';

alter table public.orders add column preparing_at timestamptz, add column served_at timestamptz,
  add column completed_at timestamptz, add column cancelled_at timestamptz;
alter table public.orders drop constraint orders_queued_time,
  add constraint orders_queued_time check (state in ('locked', 'cancelled') or queued_at is not null),
  add constraint orders_locked_unqueued check (state <> 'locked' or queued_at is null),
  add constraint orders_preparing_time check (state not in ('preparing', 'served', 'completed') or preparing_at is not null),
  add constraint orders_served_time check (state not in ('served', 'completed') or served_at is not null),
  add constraint orders_completed_time check ((state = 'completed') = (completed_at is not null)),
  add constraint orders_cancelled_time check ((state = 'cancelled') = (cancelled_at is not null));

-- Part 2 (step A5): refund ledger rules (D-55, Option A: shape in the CHECK, state rule in the trigger) and
-- audit_reason_required (plan D-9). No refund row and no visit.cancelled / credit.refunded audit row exists yet
-- (04 refused every refund), so every existing row satisfies the new constraints.
create unique index credit_ledger_one_refund_per_visit on public.credit_ledger (visit_id) where entry_type = 'refund';
alter table public.credit_ledger drop constraint credit_ledger_shape, add constraint credit_ledger_shape check (coalesce(case entry_type  -- A4 amendment: fail closed
  when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null and visit_id is null
  when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null and visit_id is null
  when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'debit' then quantity < 0
  when 'refund' then quantity = 1 and visit_id is not null and subscription_id is null and voids_entry_id is null and order_ref is null end, false));

alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (
  action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                 'member.paused','member.resumed','credit.opening_balance','credit.voided',
                 'visit.cancelled','credit.refunded') or reason is not null);

-- Trigger functions (spec M1 trigger functions): plpgsql, security invoker, empty search_path. EXECUTE revoked from
-- public, anon, authenticated and service_role (architect I-6: definer callers and triggers run as owner).
-- create or replace keeps the triggers (unchanged) and the ACL; the revokes are restated.

-- 04 body verbatim + the four 05 timestamps nulled (D-58: set by the update trigger only).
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
  new.preparing_at := null;
  new.served_at := null;
  new.completed_at := null;
  new.cancelled_at := null;
  return new;
end;
$$;
revoke execute on function private.orders_before_insert() from public, anon, authenticated, service_role;

-- (1) 04 identity check verbatim (state, state_changed_at, queued_at and the four timestamps are the free columns);
-- (2) the edge table (AC-13), anything else incl. the same state → 23514; (3) server timestamps: every stored
-- timestamp is kept, the column of the new state is set to now() (queued only for the shake unlock).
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

-- (1) 04 identity check verbatim, 05 message; (2) status only active → completed | cancelled, ended_at = now();
-- status unchanged → ended_at kept and end_reason must not change. The end_reason value is checked by the
-- visits_end_reason CHECK (after this trigger).
create or replace function private.visits_before_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (new.id, new.membership_id, new.user_id, new.center_id, new.service_day, new.token_no, new.accepted_at,
      new.scan_to_submit_ms, new.request_id)
     is distinct from
     (old.id, old.membership_id, old.user_id, old.center_id, old.service_day, old.token_no, old.accepted_at,
      old.scan_to_submit_ms, old.request_id) then
    raise exception 'visits: only status, ended_at and end_reason may change' using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    if not (old.status = 'active' and new.status in ('completed', 'cancelled')) then
      raise exception 'visits: invalid status change' using errcode = '23514';
    end if;
    new.ended_at := pg_catalog.now();
  else
    new.ended_at := old.ended_at;
    if new.end_reason is distinct from old.end_reason then
      raise exception 'visits: invalid status change' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function private.visits_before_update() from public, anon, authenticated, service_role;

-- AC-13 / AC-2 backstop, checked at commit for every updated order or visit: the visit status and its tea and shake
-- states must form one of the consistent shapes (active: tea open or completed, shake locked until the tea is
-- completed and then queued/preparing; completed: tea completed, shake served; cancelled: tea served/completed/
-- cancelled, shake cancelled). A missing order fails the check (no state = no shape).
create function private.visit_state_check() returns trigger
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

create constraint trigger orders_state_consistent after update on public.orders
  deferrable initially deferred
  for each row execute function private.visit_state_check();
create constraint trigger visits_state_consistent after update on public.visits
  deferrable initially deferred
  for each row execute function private.visit_state_check();

-- create or replace: the trigger credit_ledger_reserved_types is unchanged and still fires after
-- credit_ledger_before_insert by name (N1), so the 03 lock / void / non-negative rules run first.
-- Refund (D-55): allowed only as +1 naming a cancelled visit of the same membership whose shake is cancelled, which
-- has its own −1 debit, at an active center; the membership status is not checked (paused allowed, O-2).
-- The debit branch is 04 verbatim. Anything else keeps the 03/04 error text.
create or replace function private.credit_ledger_reserved_types() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.entry_type = 'refund' then
    if new.visit_id is null
       or new.quantity <> 1
       or not exists (
         select 1
           from public.visits v
           join public.centers c on c.id = v.center_id
          where v.id = new.visit_id
            and v.membership_id = new.membership_id
            and v.status = 'cancelled'
            and exists (select 1 from public.orders o
                         where o.visit_id = v.id and o.kind = 'shake' and o.state = 'cancelled')
            and exists (select 1 from public.credit_ledger d
                         where d.entry_type = 'debit' and d.quantity = -1 and d.visit_id = v.id
                           and d.membership_id = new.membership_id)
            and c.is_active) then
      raise exception 'credit_ledger: entry type reserved' using errcode = '22023';
    end if;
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
revoke execute on function private.credit_ledger_reserved_types() from public, anon, authenticated, service_role;

-- AC-12 / AC-21, checked at commit for every refund: a credit_ledger_notes row with a reason by staff or a center
-- admin, and an audit row (credit.refunded naming the entry, or visit.cancelled whose after.refund_entry_id names it).
create function private.credit_ledger_refund_complete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not (exists (select 1 from public.credit_ledger_notes n
                   where n.entry_id = new.id
                     and n.reason is not null
                     and n.actor_role in ('staff', 'center_admin'))
          and exists (select 1 from public.audit_events a
                       where (a.action = 'credit.refunded' and a.object_id = new.id)
                          or (a.action = 'visit.cancelled' and a.after->>'refund_entry_id' = new.id::text))) then
    raise exception 'credit_ledger: refund needs a reason, an actor and an audit row' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.credit_ledger_refund_complete() from public, anon, authenticated, service_role;

create constraint trigger credit_ledger_refund_complete after insert on public.credit_ledger
  deferrable initially deferred
  for each row when (new.entry_type = 'refund') execute function private.credit_ledger_refund_complete();

-- Part 3 (step A6): staff/admin reads (D-56; supersedes D-49). Spec: Data model → M1 RLS policies, M1 helpers,
-- M1 views, M1–M3 grants summary.
-- RLS policies: the three 04 policies dropped and recreated, SELECT only, to authenticated. The member own-row branch
-- is the 04 text; staff/center_admin of the center via private.my_center_ids, platform admins all (both D-34 helpers:
-- session_live and no pending PIN). Indexes on center_id exist (visits_center_time, orders_center_queue,
-- menu_items_center_kind).
drop policy visits_select on public.visits;
create policy visits_select on public.visits
  for select to authenticated
  using ((user_id = (select auth.uid()) and not (select private.pin_change_pending())
          and center_id in (select private.my_member_center_ids()))
         or center_id in (select private.my_center_ids('{staff,center_admin}'))
         or (select private.is_platform_admin()));
drop policy orders_select on public.orders;
create policy orders_select on public.orders
  for select to authenticated
  using ((user_id = (select auth.uid()) and not (select private.pin_change_pending())
          and center_id in (select private.my_member_center_ids()))
         or center_id in (select private.my_center_ids('{staff,center_admin}'))
         or (select private.is_platform_admin()));
drop policy menu_items_select on public.menu_items;
create policy menu_items_select on public.menu_items
  for select to authenticated
  using ((is_active and center_id in (select private.my_member_center_ids()))
         or center_id in (select private.my_center_ids('{staff,center_admin}'))
         or (select private.is_platform_admin()));

-- Helpers (D-24 category): sql, stable, security definer, empty search_path. They answer only for the caller's staff
-- centers (my_center_ids requires session_live and no pending PIN), so anyone else gets null / false.
create function private.queue_member_name(p_membership_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.display_name from public.center_memberships m
   where m.id = p_membership_id
     and m.center_id in (select private.my_center_ids('{staff,center_admin}'))
$$;
revoke execute on function private.queue_member_name(uuid) from public, anon, authenticated;
grant execute on function private.queue_member_name(uuid) to authenticated, service_role;

create function private.visit_refunded(p_visit_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.credit_ledger e join public.visits v on v.id = e.visit_id
                  where e.visit_id = p_visit_id and e.entry_type = 'refund'
                    and v.center_id in (select private.my_center_ids('{staff,center_admin}')))
$$;
revoke execute on function private.visit_refunded(uuid) from public, anon, authenticated;
grant execute on function private.visit_refunded(uuid) to authenticated, service_role;

-- Views: security_invoker, so the base tables' RLS decides the rows; names and refund flags only through the
-- helpers. No phone, balance or profile column.
create view public.staff_queue with (security_invoker = true) as
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       private.queue_member_name(v.membership_id) as member_name,
       (v.user_id = (select auth.uid())) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       private.visit_refunded(v.id) as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
 where v.center_id in (select private.my_center_ids('{staff,center_admin}'))
   and v.service_day = (pg_catalog.now() at time zone c.timezone)::date;

-- Not served (cancelled visits of the last 7 service days; 7 = NOT_SERVED_WINDOW_DAYS).
create view public.staff_unserved_visits with (security_invoker = true) as
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       private.queue_member_name(v.membership_id) as member_name,
       (v.user_id = (select auth.uid())) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       private.visit_refunded(v.id) as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
 where v.center_id in (select private.my_center_ids('{staff,center_admin}'))
   and v.status = 'cancelled'
   and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7;

-- I-7: create or replace resets reloptions unless restated, so security_invoker is restated. The 04 columns stay
-- unchanged and in order; four appended (C-1). refunded reads the member's own ledger rows under their RLS.
create or replace view public.my_visits with (security_invoker = true) as
select v.id as visit_id, v.center_id, c.name as center_name, v.token_no, v.service_day, v.status, v.accepted_at,
       t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       s.state as shake_state, s.item_label as shake_label,
       v.end_reason, v.ended_at,
       (v.service_day = (pg_catalog.now() at time zone c.timezone)::date) as is_current_day,
       exists (select 1 from public.credit_ledger e where e.visit_id = v.id and e.entry_type = 'refund') as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
 where v.user_id = (select auth.uid());

-- View grants (D-14): revoke all (incl. TRUNCATE, TRIGGER, REFERENCES), then SELECT only; my_visits re-stated.
revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;
revoke all on public.staff_unserved_visits from anon, authenticated, service_role;
grant select on public.staff_unserved_visits to authenticated, service_role;
revoke all on public.my_visits from anon, authenticated, service_role;
grant select on public.my_visits to authenticated, service_role;

-- Part 4 (step A7): platform settings (owner 08:33; AC-19b; D-59). Spec: Data model → M1 platform settings, M1–M3
-- grants summary. One platform-wide row; written only by public.admin_set_platform_settings (M2); no client or
-- service_role write grant. The policy uses the D-24 helpers, so a dead session, a pending PIN or an inactive-only
-- staff reads 0 rows; members read nothing. No sequence (A-37: nothing to revoke).
create table public.platform_settings (
  id uuid primary key default '00000000-0000-4000-8000-000000000001'
     check (id = '00000000-0000-4000-8000-000000000001'),                 -- single row; fixed id = audit object_id
  staff_poll_interval_ms integer not null default 2000 check (staff_poll_interval_ms between 1000 and 30000),
  tv_poll_interval_ms integer not null default 2000 check (tv_poll_interval_ms between 1000 and 30000),
  tv_served_linger_s integer not null default 60 check (tv_served_linger_s between 0 and 600),
  updated_at timestamptz not null default now(),
  updated_by uuid                                                          -- null = migration default; no FK (as audit)
);
insert into public.platform_settings default values;
alter table public.platform_settings enable row level security;
create policy platform_settings_select on public.platform_settings
  for select to authenticated
  using ((select private.is_platform_admin())
         or exists (select 1 from private.my_center_ids('{staff,center_admin}')));
revoke all on public.platform_settings from anon, authenticated, service_role;
grant select (staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s) on public.platform_settings to authenticated;
grant select on public.platform_settings to service_role;

-- Guard (every role, the owner included): DELETE, TRUNCATE and a second INSERT → 42501 'platform_settings: single
-- row, never deleted'; UPDATE of id → 42501; every UPDATE sets updated_at := now() (a supplied value is overwritten).
create function private.platform_settings_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE'
     or (tg_op = 'INSERT' and exists (select 1 from public.platform_settings)) then
    raise exception 'platform_settings: single row, never deleted' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id then
      raise exception 'platform_settings: id is immutable' using errcode = '42501';
    end if;
    new.updated_at := pg_catalog.now();
  end if;
  return new;
end;
$$;
revoke execute on function private.platform_settings_guard() from public, anon, authenticated, service_role;

create trigger platform_settings_guard before insert or update or delete on public.platform_settings
  for each row execute function private.platform_settings_guard();
create trigger platform_settings_no_truncate before truncate on public.platform_settings
  for each statement execute function private.platform_settings_guard();
