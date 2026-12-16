-- Rollback for 07-M4 20261215000001_guest_visits (dev/staging only; never prod: not promoted). Run after
-- 20261215000002.down. Spec 07-B: Data model → Down scripts. One-way once an environment holds a guest visit
-- (05 F1): the guard below refuses (55000) and changes nothing; fix forward instead. Never deletes a row (D-38).
-- Restores: visits_before_update and orders_before_insert (05 bodies, 20261210000001) and visits_check_complete
-- (04 body, 20261206000001) verbatim, each with its source's revoke line and no grant (plan N-3); then the four
-- 07-B constraints dropped, the three columns NOT NULL again, visits.kind and type visit_kind dropped.

do $$ begin
  if exists (select 1 from public.visits where kind = 'guest') then
    raise exception 'M4 down refused: guest visits exist (one-way; fix forward)' using errcode = '55000';
  end if;
end $$;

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

create or replace function private.visits_check_complete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'tea') <> 1
     or (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'shake') <> 1
     or (select count(*) from public.credit_ledger e
          where e.visit_id = new.id and e.entry_type = 'debit' and e.quantity = -1
            and e.membership_id = new.membership_id) <> 1 then
    raise exception 'visits: a visit needs one tea, one shake and one debit' using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke execute on function private.visits_check_complete() from public, anon, authenticated;

alter table public.orders drop constraint orders_visit_center_fk;
alter table public.visits drop constraint visits_center_ident;
alter table public.visits drop constraint visits_center_fk;
alter table public.visits drop constraint visits_kind_shape;
alter table public.visits alter column membership_id set not null, alter column user_id set not null;
alter table public.orders alter column user_id set not null;
alter table public.visits drop column kind;
drop type public.visit_kind;
